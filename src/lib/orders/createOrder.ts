import { sql } from "@/lib/db";
import { activeWebMinimum, belowMinimumMessage } from "@/lib/orders/minOrderTrial";
import { casablancaToday } from "@/lib/crm/facts";
import { getSettings } from "@/lib/queries/settings";
import { isValidMoroccanPhone, normalizePhone } from "@/lib/phone";
import { isRateLimited } from "@/lib/orders/rateLimit";
import {
  StockConflictError,
  sumLines,
  writeWebsiteOrderLines,
  type OrderLine,
  type RejectedLine,
} from "@/lib/orders/orderLines";
import { resolveOrderLines, WEBSITE_LINE_RULES } from "@/lib/orders/resolveLines";
import { notifyNewOrder } from "@/lib/notifications/notifyNewOrder";
import { sendCapiEvent } from "@/lib/pixel/capi";
import { writeServerOrderSubmittedEvent } from "@/lib/analytics/serverPurchase";
import { resolveFbc } from "@/lib/pixel/fbc";
import { capiIdentityFromRequest } from "@/lib/pixel/identity";
import { isAdTrackingAllowed, parseAdConsent } from "@/lib/privacy/consent";
import { attributionForConsent } from "@/lib/privacy/attribution";
import { toInternationalDigits } from "@/lib/phone";
import { getSiteUrl } from "@/lib/siteUrl";
import { customerAddressOrNull } from "@/lib/orders/customerAddress";
import { sanitizeAttribution } from "@/lib/attribution/types";
import type {
  CreateOrderFieldError,
  CreateOrderInput,
  CreateOrderResult,
} from "@/lib/orders/types";

const GENERIC_ERROR: CreateOrderResult = {
  ok: false,
  errors: [
    {
      field: "general",
      message:
        "تعذّر إرسال الطلب حالياً بسبب مشكلة تقنية مؤقتة. الرجاء المحاولة مرة أخرى بعد قليل، أو التواصل معنا عبر واتساب.",
    },
  ],
};

function validateStructure(input: CreateOrderInput): CreateOrderFieldError[] {
  const errors: CreateOrderFieldError[] = [];

  if (!input.items || input.items.length === 0) {
    errors.push({ field: "items", message: "السلة فارغة." });
  }

  if (!input.customer.fullName?.trim()) {
    errors.push({ field: "fullName", message: "الاسم الكامل إجباري." });
  } else if (input.customer.fullName.trim().length > 100) {
    errors.push({ field: "fullName", message: "الاسم طويل جداً (100 حرف كحد أقصى)." });
  }

  if (!input.customer.phone?.trim() || !isValidMoroccanPhone(input.customer.phone)) {
    errors.push({
      field: "phone",
      message: "رقم الهاتف غير صحيح. يجب أن يكون رقماً مغربياً صالحاً (مثال: 0612345678).",
    });
  }

  if (!input.customer.city?.trim()) {
    errors.push({ field: "city", message: "المدينة إجبارية." });
  } else if (input.customer.city.trim().length > 100) {
    errors.push({ field: "city", message: "اسم المدينة طويل جداً (100 حرف كحد أقصى)." });
  }

  // العنوان اختياري: يُؤكَّد مكان التسليم في مكالمة التأكيد. الطول وحده
  // يبقى محروساً، لأنه قيد في القاعدة أيضاً ولا نريد رفضاً من هناك.
  if (input.customer.address && input.customer.address.trim().length > 300) {
    errors.push({ field: "address", message: "العنوان طويل جداً (300 حرف كحد أقصى)." });
  }

  if (input.customer.notes && input.customer.notes.trim().length > 500) {
    errors.push({ field: "notes", message: "الملاحظات طويلة جداً (500 حرف كحد أقصى)." });
  }

  if (!input.idempotencyKey?.trim()) {
    errors.push({ field: "general", message: "طلب غير صالح، الرجاء إعادة تحميل الصفحة." });
  }

  return errors;
}

export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  const structuralErrors = validateStructure(input);
  if (structuralErrors.length > 0) {
    return { ok: false, errors: structuralErrors };
  }

  if (isValidMoroccanPhone(input.customer.phone) && isRateLimited(normalizePhone(input.customer.phone))) {
    return {
      ok: false,
      errors: [
        {
          field: "general",
          message:
            "تم إرسال عدة طلبات في وقت قصير من هذا الرقم. الرجاء الانتظار قليلاً قبل إعادة المحاولة، أو التواصل معنا عبر واتساب.",
        },
      ],
    };
  }

  try {
    const settings = await getSettings();

    // دفاع إضافي (defense-in-depth) وليس الحماية الأساسية — الزبون العادي
    // يُمنَع فعلياً من الوصول لهنا أصلاً لأن CheckoutClient نفسه يُعطِّل زر
    // الإرسال ولا يبني رابط واتساب حين تكون الطلبات متوقفة (انظر
    // CheckoutClient.tsx). هذا الفحص هنا يحمي فقط من استدعاء مباشر لـ
    // submitOrder متجاوزاً الواجهة (مثلاً عبر إعادة إرسال نموذج قديم).
    if (!settings.codEnabled) {
      return {
        ok: false,
        errors: [
          {
            field: "general",
            message: "استقبال الطلبات الجديدة متوقف مؤقتاً. الرجاء التواصل معنا عبر واتساب.",
          },
        ],
      };
    }

    // نفس المُحلِّل الذي يستعمله الطلب اليدوي وتعديل الطلب، بقواعد الموقع:
    // لا ثمن خاص، والكمية الدنيا ومضاعفاتها مُلزِمة، والتوفّر مُلزِم.
    const {
      lines: lineItems,
      errors: itemErrors,
      rejected: preRejected,
    } = await resolveOrderLines(
      input.items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
      })),
      WEBSITE_LINE_RULES
    );

    if (itemErrors.length > 0) {
      return { ok: false, errors: itemErrors };
    }

    // كل السطور مرفوضة: لا معنى لطلب فارغ.
    if (lineItems.length === 0) {
      return {
        ok: false,
        errors: preRejected.length > 0
          ? preRejected.map((r) => ({ field: `item:${r.line.productId}:base`, message: r.reason }))
          : [{ field: "items", message: "السلة فارغة." }],
      };
    }

    const subtotal = sumLines(lineItems);

    // تجربة الحد الأدنى لطلبيات الموقع (مطفأة افتراضياً). هذا المسار للموقع
    // وحده؛ الطلبيات اليدوية وواتساب تمرّ من createManualOrder ولا يمسّها.
    // الواجهة تمنع الإرسال قبل هذا؛ الفحص هنا دفاع إضافي لاستدعاء مباشر.
    const webMinimum = activeWebMinimum(settings.webMinOrderTrial, casablancaToday());
    if (webMinimum !== null && subtotal < webMinimum) {
      return { ok: false, errors: [{ field: "general", message: belowMinimumMessage(webMinimum, subtotal) }] };
    }

    // حُذف حاجز الحد الأدنى للطلب عمداً: كان يمنع زبوناً اختار فعلاً ما
    // يريد من إتمام طلبه، وهو أكبر نزيف في مسار الشراء. الكمية الدنيا لكل
    // منتج تبقى مطبَّقة كما هي (انظر resolveLines)، والأسعار والمخزون
    // كذلك — الملغى هو الحدّ الإجمالي وحده.

    const normalizedPhone = normalizePhone(input.customer.phone);

    let stockConflict: CreateOrderFieldError | null = null;
    let outcome: { reserved: OrderLine[]; rejected: RejectedLine[] } | null = null;
    const readOutcome = () => outcome as { reserved: OrderLine[]; rejected: RejectedLine[] } | null;

    // النسب يُنقّى هنا لا في المتصفح: ما يصل من العميل غير موثوق. تنقية
    // فاشلة تعني NULL — لا استثناء ولا طلباً مرفوضاً.
    // معرّفات النقر لا تُخزَّن بلا موافقة؛ وسوم UTM تبقى (إحصاء لا يُعرّف أحداً).
    const adConsent = parseAdConsent(input.requestContext?.adConsent);
    const attribution = attributionForConsent(sanitizeAttribution(input.attribution), adConsent);
    const attributionFirst = attribution?.first ? sql.json(attribution.first) : null;
    const attributionLast = attribution?.last ? sql.json(attribution.last) : null;

    // مصاريف التوصيل غير معلومة وقت الطلب — فتُكتب NULL لا صفراً.
    //
    // الفرق ليس شكلياً: صفرٌ يعني «الزبون لا يدفع شيئاً مقابل التوصيل»،
    // وهو بالضبط الوعد الذي أُلغي. وNULL يعني «لم يُحدَّد بعد»، وهو ما
    // تقوله السياسة الحالية حرفياً: التوصيل متوفّر، ومصاريفه تُحدَّد لكل
    // طلب عند التأكيد. كتابةُ صفرٍ هنا كانت ستُبقي الوعد حيّاً في
    // القاعدة وفي بون التحضير وفي كل تقرير، بعد أن اختفى من الواجهة.
    //
    // وNULL ليس مساراً جديداً: هو ما كان عليه طلب الموقع قبل المجانية،
    // ولوحة الإدارة تملأه بعد أن يُعرف عدد الكراتين (updateOrderLines
    // وactions.ts)، وكل قارئ يتعامل معه أصلاً — `coalesce(final_total,
    // items_subtotal)` في التقارير، و`order.finalTotal &&` في بون
    // التحضير والوصل.
    //
    // ولا علاقة لهذا بـactual_delivery_cost: ذاك ما ندفعه نحن لشركة
    // التوصيل، ويبقى كما هو تماماً للمحاسبة الداخلية.
    const deliveryFee = null;
    const finalTotal = null;

    // لقطة هوية جلسة **الزبون** لـConversions API.
    //
    // تُحفظ الآن لأن حدث `Purchase` يُرسَل لاحقاً — عند التأكيد التجاري،
    // من فعل المدير. ولو قُرئت الهوية وقتها لأخذنا IP المدير وUser-Agent
    // متصفحه وكوكي `_fbp` الخاصة به، فتبدو كل التحويلات من شخص واحد. وهذا
    // أسوأ من ألّا نُرسل شيئاً: إسنادٌ خاطئ لا يُعلن عن نفسه.
    //
    // و`fbc` تُبنى هنا لا هناك: الكوكي حاضرة الآن إن كانت، و`fbclid` مع
    // لحظته محفوظان في الإسناد — فنُثبّت القيمة الصحيحة في وقتها بدل
    // محاولة استرجاعها بعد ساعات.
    //
    // بلا موافقة لا لقطة إطلاقاً — انظر lib/pixel/identity.ts.
    const lastTouch = attribution?.last ?? attribution?.first ?? null;
    const identitySnapshot = capiIdentityFromRequest(input.requestContext, lastTouch);
    const capiIdentity = identitySnapshot ? sql.json(identitySnapshot) : null;

    // ونفس العلّة في GA4: شراء GA4 انتقل هو أيضاً إلى لحظة التأكيد، فصار
    // `client_id` و`session_id` يلزمان بعد ساعات من مغادرة الزبون. وهما
    // كوكيّان في متصفحه لا في متصفح المدير — فيُلتقطان الآن أو لا يوجدان.
    const gaIdentity = sql.json({
      clientId: input.requestContext?.gaClientId ?? null,
      sessionId: input.requestContext?.gaSessionId ?? null,
    });

    const result = await sql.begin(async (trx) => {
      const inserted = await trx<{ id: number; public_reference: string; order_number: string }[]>`
        insert into public.orders (
          customer_name, customer_phone, customer_city, customer_address,
          customer_notes, items_subtotal, delivery_fee, final_total,
          status, source, idempotency_key,
          attribution_first, attribution_last, capi_identity, ga_identity,
          ad_consent, ad_consent_source
        ) values (
          ${input.customer.fullName.trim()}, ${normalizedPhone}, ${input.customer.city.trim()},
          ${customerAddressOrNull(input.customer.address)}, ${input.customer.notes?.trim() || null},
          ${subtotal}, ${deliveryFee}, ${finalTotal},
          'new', 'website', ${input.idempotencyKey},
          ${attributionFirst}, ${attributionLast}, ${capiIdentity}, ${gaIdentity},
          ${adConsent}, ${adConsent === "unknown" ? null : "website_banner"}
        )
        on conflict (idempotency_key) do nothing
        returning id, public_reference, order_number
      `;

      if (inserted.length > 0) {
        const orderId = inserted[0].id;

        // الطلب يُحفظ كما اختاره الزبون كاملاً: ما تَوفّر يُحجز مخزونه،
        // وما لم يتوفّر يُكتب بحالته وسببه بلا خصم. سطر واحد ناقص لم يعد
        // يُسقط 154 سطراً كما كان يحدث.
        const written = await writeWebsiteOrderLines(trx, orderId, lineItems, preRejected);
        outcome = written;

        const note =
          written.rejected.length > 0
            ? `طلب جديد من الموقع — ${written.rejected.length} منتجاً يحتاج مراجعة مخزون`
            : "طلب جديد من الموقع";
        if (written.rejected.length > 0) {
          await trx`update public.orders set status = 'needs_review' where id = ${orderId}`;
        }

        await trx`
          insert into public.order_status_history (order_id, status, note)
          values (${orderId}, ${written.rejected.length > 0 ? "needs_review" : "new"}, ${note})
        `;

        return {
          id: orderId,
          publicReference: inserted[0].public_reference,
          orderNumber: inserted[0].order_number,
          isNew: true as const,
        };
      }

      // تعارض على idempotency_key => نفس الطلب أُرسل مسبقاً (ضغط مزدوج على
      // الزر مثلاً). نُعيد مرجع الطلب الموجود أصلاً بدل إنشاء طلب مكرر ودون
      // إعادة حجز المخزون مرة ثانية.
      const existing = await trx<{ id: number; public_reference: string; order_number: string }[]>`
        select id, public_reference, order_number from public.orders
        where idempotency_key = ${input.idempotencyKey}
        limit 1
      `;
      if (!existing[0]) return null;

      // حالة المراجعة تُقرأ من الطلب المحفوظ نفسه، لا من هذه المحاولة.
      // بدونها كانت إعادة الإرسال بنفس المفتاح تُرجع needsReview=false على
      // طلب جزئي، فيُطلق العميل Purchase على بيع لم يكتمل.
      const [{ pending }] = await trx<{ pending: number }[]>`
        select count(*)::int as pending from public.order_items
        where order_id = ${existing[0].id} and line_status <> 'reserved'
      `;
      return {
        id: existing[0].id,
        publicReference: existing[0].public_reference,
        orderNumber: existing[0].order_number,
        isNew: false as const,
        pendingLines: pending,
      };
    }).catch((error) => {
      if (error instanceof StockConflictError) {
        stockConflict = {
          field: `item:${error.line.productId}:${error.line.variantId ?? "base"}`,
          message: `الكمية المطلوبة من "${error.line.nameSnapshot}" لم تعد متوفرة بالكامل في المخزون الآن. الرجاء تعديل الكمية أو إزالة المنتج.`,
        };
        return null;
      }
      throw error;
    });

    if (stockConflict) {
      return { ok: false, errors: [stockConflict] };
    }

    if (!result) {
      console.error("createOrder: فشل الحصول على مرجع الطلب بعد الإدخال");
      return GENERIC_ERROR;
    }

    // طلب فيه سطر يحتاج مراجعة ليس بيعاً مكتملاً: لا Purchase له.
    const needsReview =
      (readOutcome()?.rejected.length ?? 0) > 0 || (result.pendingLines ?? 0) > 0;

    // الشراء يُسجَّل من الخادم لا من المتصفح.
    //
    // كان المتصفح يُطلق الأحداث الثلاثة فقط إذا وصله تأكيد الحفظ خلال 2.5
    // ثانية، ثم ينتقل فوراً إلى واتساب — فطلب يُحفظ ببطء يبقى طلباً حقيقياً
    // بلا أي حدث شراء في أي نظام. `result.isNew` هو الحارس الوحيد المطلوب
    // لـexactly-once: إدخال الطلب محروس بـ`on conflict (idempotency_key)
    // do nothing`، فإعادة الإرسال بنفس المفتاح ترجع الطلب القائم بلا تسجيل
    // ثانٍ. وطلب ينتظر مراجعة مخزون ليس بيعاً مكتملاً فلا شراء له.

    // الطلب وصل وحُفظ. ما يُرسَل هنا هو **إرسال طلب**، لا بيعة: الزبون
    // يؤكّد في واتساب بعد هذا، وما لا يُؤكَّد يُلغى. حدث `Purchase` انتقل
    // إلى لحظة التأكيد التجاري (lib/pixel/sendDeferredPurchase.ts).
    //
    // ولا شرط `!needsReview` على القياس والإشعار: طلبٌ فيه سطر ينتظر مراجعة
    // مخزون هو طلب حقيقي وصل، ويجب أن يُسجَّل ويُنبّه عليه أحد. حالته
    // تُقرأ من `orders.status` عند الحاجة، فلا تضيع المعلومة.
    if (result.isNew) {
      const itemsCount = lineItems.reduce((sum, line) => sum + line.quantity, 0);

      // القياس الداخلي: بعد تثبيت المعاملة عمداً — صفّ قياس داخلها يعني أن
      // خطأ في القياس يُلغي طلباً حقيقياً، وهذا مرفوض هنا كما في كل مسار
      // قياس آخر في المشروع.
      await writeServerOrderSubmittedEvent(sql, {
        orderId: result.id,
        orderValue: subtotal,
        quantity: itemsCount,
        sessionId: input.requestContext?.analyticsSessionId,
        context: input.requestContext?.analyticsContext,
      });

      const siteUrl = getSiteUrl();
      const base = siteUrl ?? "";
      // إشعار "أفضل مجهود": لا ننتظره (fire-and-forget) ولا يمكن أبداً أن
      // يمحو الطلب المحفوظ فعلاً إذا فشل — انظر notifyNewOrder.
      void notifyNewOrder({
        orderNumber: result.orderNumber,
        publicReference: result.publicReference,
        customerName: input.customer.fullName.trim(),
        customerPhone: normalizedPhone,
        city: input.customer.city.trim(),
        itemsSubtotal: subtotal.toFixed(2),
        itemsCount: lineItems.length,
        adminOrderUrl: `${base}/admin/orders/${result.id}`,
        pickingSlipUrl: `${base}/admin/orders/${result.id}/picking-slip.pdf`,
      });

      // Meta Conversions API — `OrderSubmitted` (حدث مخصَّص).
      //
      // ليس `Lead`: ذاك يُصنَّف عند Meta أعلى القُمع فتُحسِّن لكمية رخيصة،
      // والزبون هنا عمّر النموذج كاملاً على سلّة لها ثمن. وليس `Purchase`:
      // تلك هي الإشارة التي كانت مبكّرة وتسبّبت في كل التضخيم.
      //
      // `event_id` = idempotencyKey، ومعرّف الشراء المؤجَّل مختلف عنه
      // (`purchase:<orderId>`) عمداً: معرّفٌ واحد لحدثين يعني أن Meta قد
      // تعتبر أحدهما تكراراً للآخر فتُسقطه.
      //
      // وبلا موافقة لا شيء يُرسَل إلى Meta — لا هذا ولا الشراء لاحقاً.
      if (isAdTrackingAllowed(adConsent)) void sendCapiEvent({
        eventName: "OrderSubmitted",
        eventId: input.idempotencyKey,
        eventSourceUrl: input.requestContext?.eventSourceUrl,
        userData: {
          phone: toInternationalDigits(normalizedPhone),
          externalId: toInternationalDigits(normalizedPhone),
          clientIpAddress: input.requestContext?.clientIpAddress,
          clientUserAgent: input.requestContext?.clientUserAgent,
          fbp: input.requestContext?.fbp,
          fbc:
            resolveFbc({
              cookieFbc: input.requestContext?.fbc,
              fbclid: lastTouch?.fbclid,
              fbclidAt: lastTouch?.at,
              host: input.requestContext?.eventSourceUrl,
            }) ?? undefined,
        },
        customData: {
          content_ids: lineItems.map((line) => line.skuSnapshot),
          content_type: "product",
          currency: "MAD",
          value: subtotal,
          num_items: itemsCount,
          contents: lineItems.map((line) => ({
            id: line.skuSnapshot,
            quantity: line.quantity,
            item_price: line.unitPrice,
          })),
        },
      });

      // ولا شراء GA4 هنا بعد اليوم. كان يُرسَل من هذا الموضع بالضبط، أي
      // لحظة وصول الطلب — فكانت GA4 تقول "بيعة" عن طلبٍ لم يؤكّده أحد،
      // ويختلف رقمها عن رقم Meta بلا سبب مفهوم. صار شراء GA4 يُرسَل من
      // lib/pixel/sendDeferredPurchase.ts عند التأكيد التجاري، بحرسه الخاص
      // (`ga_purchase_sent_at`) لأن GA4 لا تُلغي التكرار حسب
      // `transaction_id` — فحرسٌ عندنا أو إيرادٌ مضاعف، لا ثالث.
    }

    return {
      ok: true,
      needsReview,
      rejectedLines: (readOutcome()?.rejected ?? []).map((r) => ({
        name: r.line.nameSnapshot,
        sku: r.line.skuSnapshot,
        quantity: r.line.quantity,
        reason: r.reason,
      })),
      publicReference: result.publicReference,
      // رقم الطلب المقروء — تحتاجه رسالة واتساب لتُحيل الفريق إلى اللوحة
      // بدل سرد المنتجات، فلم يعد يكفي أن يبقى داخل المعاملة.
      orderNumber: result.orderNumber,
    };
  } catch (error) {
    console.error("createOrder: خطأ غير متوقع أثناء إنشاء الطلب", error);
    return GENERIC_ERROR;
  }
}
