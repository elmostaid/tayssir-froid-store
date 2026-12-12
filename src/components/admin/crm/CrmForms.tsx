"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import {
  logContactAction,
  saveCustomerProfileAction,
  setOpportunityStateAction,
  snoozeOpportunityAction,
  type CrmActionState,
} from "@/app/admin/(protected)/customers/actions";

/**
 * نماذج الإدارة التجارية. كل واحد يسجّل فعلاً بشرياً فقط (ملاحظة، نتيجة
 * مكالمة، تأجيل، إغلاق). لا شيء هنا يرسل رسالة لزبون.
 * الحقول كبيرة (min-h-11) لأنها تُستعمل من الهاتف أثناء المكالمة.
 */

const initial: CrmActionState = { error: null };

function Feedback({ state, ok }: { state: CrmActionState; ok: string }) {
  if (state.error) return <p className="text-xs font-semibold text-red-700" role="alert">{state.error}</p>;
  if (state.savedAt) return <p className="text-xs font-semibold text-green-700" role="status">{ok}</p>;
  return null;
}

const input = "min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-brand-turquoise focus:outline-none";

export function CustomerProfileForm({
  token,
  customerType,
  vipOverride,
  notes,
  doNotContact,
  vipAuto,
  typeLabels,
}: {
  token: string;
  customerType: string;
  vipOverride: boolean | null;
  notes: string;
  doNotContact: boolean;
  vipAuto: boolean;
  typeLabels: Record<string, string>;
}) {
  const [state, action, pending] = useActionState(saveCustomerProfileAction, initial);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="customer" value={token} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-xs font-semibold text-neutral-700">
          نوع الزبون
          <select name="customerType" defaultValue={customerType} className={`${input} mt-1`}>
            {Object.entries(typeLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="text-xs font-semibold text-neutral-700">
          VIP
          <select name="vip" defaultValue={vipOverride === null ? "auto" : vipOverride ? "yes" : "no"} className={`${input} mt-1`}>
            <option value="auto">حسب المعايير ({vipAuto ? "VIP حالياً" : "ليس VIP حالياً"})</option>
            <option value="yes">VIP دائماً</option>
            <option value="no">ليس VIP</option>
          </select>
        </label>
      </div>
      <label className="text-xs font-semibold text-neutral-700">
        ملاحظات داخلية (لا يراها الزبون)
        <textarea name="notes" defaultValue={notes} maxLength={4000} rows={4} className={`${input} mt-1`} placeholder="مثلاً: يشتري قبل الشتاء، يفضّل الدفع عند الاستلام، عنده ورشة في…" />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm text-neutral-800">
        <input type="checkbox" name="doNotContact" defaultChecked={doNotContact} className="h-5 w-5" />
        لا تتصل به (يُستبعد من الفرص)
      </label>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand-turquoise px-5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "جارٍ الحفظ…" : "حفظ"}
        </button>
        <Feedback state={state} ok="تم الحفظ." />
      </div>
    </form>
  );
}

export function ContactLogForm({ token, compact = false }: { token: string; compact?: boolean }) {
  const [state, action, pending] = useActionState(logContactAction, initial);
  const formRef = useRef<HTMLFormElement>(null);
  // مفتوح إن لم يكن مختصراً، أو فُتح بعد آخر حفظ ناجح (الحفظ يُغلقه تلقائياً).
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const lastSaved = state.error ? 0 : (state.savedAt ?? 0);
  const open = !compact || (openedAt !== null && openedAt > lastSaved);
  const setOpen = (value: boolean) => setOpenedAt(value ? Date.now() : null);
  useEffect(() => {
    if (state.savedAt && !state.error) formRef.current?.reset();
  }, [state.savedAt, state.error]);

  if (!open) {
    return (
      <div className="flex flex-col gap-1">
        <button type="button" onClick={() => setOpen(true)} className="min-h-11 rounded-lg border border-brand-turquoise px-4 text-sm font-semibold text-brand-turquoise-dark">
          سجّل نتيجة التواصل
        </button>
        <Feedback state={state} ok="سُجّل التواصل." />
      </div>
    );
  }
  return (
    <form ref={formRef} action={action} className="flex flex-col gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <input type="hidden" name="customer" value={token} />
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs font-semibold text-neutral-700">
          الوسيلة
          <select name="channel" defaultValue="whatsapp" className={`${input} mt-1`}>
            <option value="whatsapp">واتساب</option>
            <option value="call">مكالمة</option>
            <option value="other">أخرى</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-neutral-700">
          النتيجة
          <select name="outcome" required defaultValue="" className={`${input} mt-1`}>
            <option value="" disabled>اختر…</option>
            <option value="ordered">طلب</option>
            <option value="interested">مهتم</option>
            <option value="no_answer">لم يردّ</option>
            <option value="not_now">ليس الآن</option>
            <option value="not_interested">غير مهتم</option>
            <option value="wrong_number">رقم خاطئ</option>
            <option value="other">أخرى</option>
          </select>
        </label>
      </div>
      <label className="text-xs font-semibold text-neutral-700">
        المتابعة المقبلة
        <select name="followUpPreset" defaultValue="" className={`${input} mt-1`}>
          <option value="">بلا موعد</option>
          <option value="2">بعد يومين</option>
          <option value="7">بعد أسبوع</option>
          <option value="14">بعد أسبوعين</option>
          <option value="30">بعد شهر</option>
          <option value="90">بعد 3 أشهر (موسم)</option>
        </select>
      </label>
      <input name="note" maxLength={1000} placeholder="ملاحظة قصيرة (اختياري)" className={input} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand-turquoise px-5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "جارٍ التسجيل…" : "تسجيل"}
        </button>
        {compact && (
          <button type="button" onClick={() => setOpen(false)} className="min-h-11 rounded-lg px-3 text-sm text-neutral-600">
            إلغاء
          </button>
        )}
        <Feedback state={state} ok="سُجّل التواصل." />
      </div>
    </form>
  );
}

export function OpportunityStateButtons({ token, closed }: { token: string; closed?: boolean }) {
  const [snoozeState, snooze, snoozing] = useActionState(snoozeOpportunityAction, initial);
  const [stateState, setState, setting] = useActionState(setOpportunityStateAction, initial);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        <form action={snooze} className="flex gap-1">
          <input type="hidden" name="customer" value={token} />
          <select name="days" defaultValue="7" aria-label="مدة التأجيل" className="min-h-10 rounded-lg border border-neutral-300 bg-white px-2 text-xs">
            <option value="3">3 أيام</option>
            <option value="7">أسبوع</option>
            <option value="14">أسبوعان</option>
            <option value="30">شهر</option>
            <option value="90">3 أشهر</option>
          </select>
          <button type="submit" disabled={snoozing} className="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-700 disabled:opacity-60">
            أجّل
          </button>
        </form>
        <form action={setState}>
          <input type="hidden" name="customer" value={token} />
          <input type="hidden" name="kind" value={closed ? "reopen" : "close"} />
          <button type="submit" disabled={setting} className="min-h-10 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-700 disabled:opacity-60">
            {closed ? "أعد فتح الفرصة" : "أغلق الفرصة"}
          </button>
        </form>
      </div>
      <Feedback state={snoozeState} ok="أُجّلت الفرصة." />
      <Feedback state={stateState} ok={closed ? "أُعيد فتحها." : "أُغلقت. تعود تلقائياً بعد طلبية مسلّمة جديدة."} />
    </div>
  );
}
