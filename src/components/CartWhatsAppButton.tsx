"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCart } from "@/components/CartProvider";
import { buildWhatsAppLink } from "@/lib/whatsapp";
import { buildCartWhatsAppMessage, orderReferenceFromKey } from "@/lib/orders/orderMessage";
import { getOrCreateWhatsappLeadKey } from "@/lib/orders/whatsappLeadKey";
import { getOrderAttribution } from "@/lib/attribution/capture";
import { trackAnalyticsEvent } from "@/lib/analytics/track";
import { toLocalMoroccanPhone } from "@/lib/phone";
import { readSavedPhone, savePhone } from "@/lib/orders/customerPhoneStore";

/**
 * «أكمل الطلب عبر واتساب» — طلب يبدأ من السلة بلا نموذج.
 *
 * **الدليل الذي أوجبه** (9 أيام، `analytics_events`): إتمام الطلب على هذا
 * الموقع ينتهي على واتساب أصلاً، لكن الطريق إليه يمرّ بثلاثة حقول إجبارية.
 * ومن يدفع هذا الثمن يختلف باختلاف المتصفّح اختلافاً حاداً:
 *
 *   متصفّح إنستغرام الداخلي   10 بدايات ← 6 طلبات   (60%)
 *   كروم على الهاتف          15 بداية  ← 5 طلبات   (33%)
 *   متصفّح فيسبوك الداخلي    40 بداية  ← 8 طلبات   (20%)  ← الأكبر والأسوأ
 *
 * ومتصفّح فيسبوك وحده جاء بـ325 إضافة للسلة من أصل 797. أي أن أكبر مصدر
 * للزبناء هو أسوأ مكان لملء نموذج. وفي نفس الأسبوع أنهى المالك ثلاثة طلبات
 * يدوياً على واتساب بـ7,751 درهم ومتوسط 2,584 — مقابل 862 للموقع.
 *
 * **ما هذا الزر وما ليس هو.** ليس بديلاً عن إتمام الطلب: النموذج يبقى
 * الزرَّ الأول بلونه ووزنه، لأنه وحده ما يُنشئ طلباً حقيقياً برقم وحجز
 * مخزون وبون تحضير. هذا مخرج ثانٍ لمن كان سيغادر — الرسالة تحمل الطلبية
 * كاملة والمرجع، والبائع يأخذ الاسم والمدينة في المحادثة.
 *
 * **ولماذا يُسجَّل حدثاً مستقلاً.** `whatsapp_from_cart` ليس تزييناً: بدونه
 * لا نعرف هل أضاف هذا المسار طلبات أم سحبها من النموذج فقط. الحدث يُرسَل
 * قبل مغادرة الصفحة عبر sendBeacon (طبقة القياس نفسها)، فينجو من الانتقال.
 *
 * **ولماذا يُسجَّل الآن في قاعدة البيانات أيضاً.** كانت هذه السلة تُبنى في
 * الرابط فقط ولا تصل لوحة الإدارة إطلاقاً إن لم يُكمل الزبون المحادثة أو
 * لم يُدخلها أحد يدوياً — طلبيات كاملة تضيع بصمت. الآن نُرسل نفس السلة
 * (بأسعار محسوبة من القاعدة، لا من المتصفح) إلى /api/whatsapp-leads بمفتاح
 * idempotency ثابت لهذه السلة تحديداً (انظر lib/orders/whatsappLeadKey.ts)
 * قبل فتح واتساب — مع keepalive:true وبلا انتظار الجواب، بنفس فلسفة
 * webCheckout.ts: لا شيء يجوز أن يؤخّر أو يمنع فتح واتساب. لا Purchase ولا
 * حجز مخزون هنا: فقط دليل أن السلة وصلت، بحالة «واتساب — بانتظار بيانات
 * الزبون» حتى تتحوّل إلى طلب حقيقي من لوحة الإدارة.
 *
 * **ولماذا الهاتف إجباري الآن (2026-12-01).** سلات كثيرة بقات «بانتظار
 * بيانات الزبون» بلا حتى وسيلة تواصل (مثال W-25E36126): الزبون ضغط ولم
 * يُرسل الرسالة، فعرفنا ماذا يريد ولم نعرف من هو. الزر يفتح الآن خانة هاتف
 * واحدة (محفوظة في المتصفح للمرة القادمة). السلة تُسجَّل مع الرقم **بمجرد
 * أن يصير صالحاً** (قبل الضغط)، ثم مرة ثانية عند الضغط بنفس المفتاح — لا
 * صفّ ثانٍ. وفتح واتساب يبقى رابطاً عادياً `<a>` بضغطة الزبون نفسها: انتظار
 * الخادم قبل الفتح كان سيجعل المتصفحات (خصوصاً متصفح فيسبوك وإنستغرام
 * الداخلي) تعامله نافذة منبثقة وتمنعه. الرقم يُكتب أيضاً في الرسالة نفسها.
 * لا Purchase ولا CAPI هنا — كما كان.
 */
export function CartWhatsAppButton({
  whatsappNumber,
  storeName,
  className,
  label = "أكمل الطلب عبر واتساب",
}: {
  whatsappNumber: string;
  storeName: string;
  /** رسوم التوصيل المُعدَّة — تحدّد سطر الخاتمة في الرسالة. */
  className?: string;
  /** نصّ الزر. `null` يعني أيقونة وحدها — للشريط الضيّق أسفل الشاشة. */
  label?: string | null;
}) {
  const { items, subtotal } = useCart();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  // الحارس الحقيقي ضد الضغط المزدوج: الحالة (opening) ما كتتحدّثش بين جوج
  // ضغطات متتابعين، الـref كيتحدّث فالحين.
  const openingRef = useRef(false);
  // آخر (مفتاح|هاتف) تسجّل — باش ما نعاودوش نفس الطلب بلا فايدة.
  const lastSaved = useRef<string | null>(null);

  // مفتاح ثابت لمحتوى هذه السلة تحديداً — محفوظ في localStorage لا في عمر
  // المكوّن وحده، فيبقى نفسه عبر الرجوع للصفحة وإعادة الضغط (انظر
  // lib/orders/whatsappLeadKey.ts). null قبل أن تُحمَّل السلة من التخزين
  // المحلي (items فارغة لحظياً)، حتى لا نولّد ونكتب مفتاحاً لسلة فارغة
  // فنمحو المفتاح الحقيقي المحفوظ من زيارة سابقة.
  const idempotencyKey = useMemo(
    () => (items.length === 0 ? null : getOrCreateWhatsappLeadKey(items)),
    [items]
  );
  // المرجع (W-XXXXXXXX) يُشتقّ من idempotencyKey بنفس الدالة المستعملة في
  // كل رسائل الطلب الأخرى، فضغطتان بنفس المفتاح تصلان دائماً بنفس المرجع.
  const reference = idempotencyKey ? orderReferenceFromKey(idempotencyKey) : null;
  const validPhone = toLocalMoroccanPhone(phone);

  const href = useMemo(() => {
    if (items.length === 0 || !reference) return null;

    // المصدر يُقرأ من آخر لمسة إعلانية محفوظة. لا نرسل مُعرّف النقرة نفسه
    // (fbclid) في رسالة واتساب — سطر مقروء يكفي لمعرفة أي قناة باعت، وحمل
    // مُعرّف يخصّ شخصاً بعينه إلى محادثة ليس له داعٍ.
    const attribution = getOrderAttribution();
    const touch = attribution?.last ?? attribution?.first ?? null;
    const parts = [touch?.utmSource, touch?.utmMedium].filter(Boolean);
    const attributionNote =
      parts.length > 0
        ? parts.join(" / ")
        : touch?.referrerHost ?? null;

    return buildWhatsAppLink(
      whatsappNumber,
      buildCartWhatsAppMessage({
        storeName,
        reference,
        items,
        subtotal,
        whatsappNumber,
        attributionNote,
        customerPhone: validPhone,
      })
    );
  }, [items, subtotal, whatsappNumber, storeName, reference, validPhone]);

  // تسجيل السلة مع الهاتف — keepalive: يكمل حتى إلا خرج المتصفح لواتساب.
  // بلا انتظار الجواب: لا شيء هنا يجوز أن يؤخّر أو يمنع فتح واتساب.
  const saveLead = useCallback(
    (customerPhone: string) => {
      if (!idempotencyKey || typeof fetch !== "function") return;
      const signature = `${idempotencyKey}|${customerPhone}`;
      lastSaved.current = signature;
      try {
        void fetch("/api/whatsapp-leads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          keepalive: true,
          body: JSON.stringify({
            cartItems: items.map((item) => ({
              productId: item.productId,
              variantId: item.variantId,
              quantity: item.quantity,
            })),
            idempotencyKey,
            customerPhone,
            attribution: getOrderAttribution(),
          }),
        }).catch(() => {
          // الشبكة طاحت: الضغطة على واتساب كتعاود الإرسال، والرقم مكتوب فالرسالة.
          if (lastSaved.current === signature) lastSaved.current = null;
        });
      } catch {
        // متصفح لا يدعم keepalive أو منع الطلب — نتجاهل بصمت.
      }
    },
    [idempotencyKey, items]
  );

  // بمجرد ما يولّي الرقم صالح (ومستقر نص ثانية)، السلة كتتسجل معاه — قبل
  // ما يضغط الزبون. إلا ما صيفطش الرسالة من بعد، الرقم كاين عندنا.
  useEffect(() => {
    if (!open || !validPhone || !idempotencyKey) return;
    if (lastSaved.current === `${idempotencyKey}|${validPhone}`) return;
    const timer = setTimeout(() => saveLead(validPhone), 500);
    return () => clearTimeout(timer);
  }, [open, validPhone, idempotencyKey, saveLead]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!href) return null;

  const icon = (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
      <path d="M12 2C6.48 2 2 6.48 2 12c0 1.85.5 3.58 1.36 5.07L2 22l5.11-1.34A9.94 9.94 0 0 0 12 22c5.52 0 10-4.48 10-10S17.52 2 12 2Zm0 18c-1.6 0-3.1-.43-4.4-1.19l-.32-.19-3.03.8.81-2.95-.2-.3A7.95 7.95 0 0 1 4 12c0-4.41 3.59-8 8-8s8 3.59 8 8-3.59 8-8 8Zm4.4-5.9c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-.24-.12-1.02-.38-1.94-1.2-.72-.64-1.2-1.44-1.34-1.68-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.7 2.6 4.12 3.64.58.25 1.03.4 1.38.51.58.18 1.11.16 1.53.1.47-.07 1.42-.58 1.62-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28Z" />
    </svg>
  );

  return (
    <>
      <button
        type="button"
        aria-label={label ?? "أكمل الطلب عبر واتساب"}
        aria-haspopup="dialog"
        onClick={() => {
          setPhone((current) => current || readSavedPhone());
          setError(null);
          openingRef.current = false;
          setOpening(false);
          setOpen(true);
        }}
        className={
          className ??
          "flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full bg-whatsapp px-5 text-base font-bold text-white transition-colors hover:bg-whatsapp-dark"
        }
      >
        {icon}
        {label}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 sm:items-center"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="wa-phone-title"
            className="w-full max-w-md rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-right shadow-xl sm:rounded-2xl"
          >
            <h2 id="wa-phone-title" className="text-lg font-bold text-neutral-800">
              رقم الهاتف ديالك
            </h2>
            <p className="mt-1 text-sm text-neutral-600">
              باش نتاصلو بيك ونأكدو الطلبية، حتى إلا ما وصلاتناش الرسالة.
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              رقمك كنستعملوه غير باش نتواصلو معاك على هاد الطلبية.
            </p>
            <label htmlFor="wa-customer-phone" className="sr-only">
              رقم الهاتف
            </label>
            <input
              id="wa-customer-phone"
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              dir="ltr"
              autoFocus
              placeholder="06 XX XX XX XX"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setError(null);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "wa-phone-error" : undefined}
              className="mt-3 min-h-12 w-full rounded-xl border border-neutral-300 px-4 text-left text-lg tracking-wide focus:border-whatsapp focus:outline-none"
            />
            {error && (
              <p id="wa-phone-error" role="alert" className="mt-2 text-sm font-semibold text-red-700">
                {error}
              </p>
            )}
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={opening ? true : undefined}
              onClick={(event) => {
                if (!validPhone) {
                  event.preventDefault();
                  setError("رقم الهاتف غير صحيح. مثال: 0612345678");
                  return;
                }
                // ضغطة ثانية سريعة: واتساب كيتفتح غير مرة وحدة.
                if (openingRef.current) {
                  event.preventDefault();
                  return;
                }
                openingRef.current = true;
                setOpening(true);
                savePhone(validPhone);
                // لا try/catch حول trackAnalyticsEvent: لا ترمي أبداً بحكم تصميمها.
                trackAnalyticsEvent("whatsapp_from_cart", { cartValue: subtotal });
                // نفس الطلب (نفس المفتاح والرقم) مرة أخرى قبل فتح واتساب: إلا
                // ما وصلش التسجيل المسبق، هادا كيوصل. ما كيزيدش صفّاً.
                saveLead(validPhone);
                // الرجوع للصفحة من واتساب: الزر كيرجع خدام.
                setTimeout(() => {
                  openingRef.current = false;
                  setOpening(false);
                }, 4000);
              }}
              className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-whatsapp px-5 text-base font-bold text-white transition-colors hover:bg-whatsapp-dark aria-disabled:opacity-70"
            >
              {icon}
              {opening ? "كنفتحو واتساب…" : "فتح واتساب وإرسال الطلب"}
            </a>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="mt-2 min-h-11 w-full rounded-full text-sm font-semibold text-neutral-600"
            >
              رجوع
            </button>
          </div>
        </div>
      )}
    </>
  );
}
