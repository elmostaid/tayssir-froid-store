import { sql } from "@/lib/db";
import { resolveOrderLines, WHATSAPP_LEAD_LINE_RULES } from "@/lib/orders/resolveLines";
import { orderReferenceFromKey } from "@/lib/orders/orderMessage";
import { sanitizeAttribution } from "@/lib/attribution/types";
import type {
  CartItemInput,
  CreateOrderFieldError,
  CreateOrderRequestContext,
} from "@/lib/orders/types";
import { parseAdConsent } from "@/lib/privacy/consent";
import { attributionForConsent } from "@/lib/privacy/attribution";
import { capiIdentityFromRequest } from "@/lib/pixel/identity";
import type { OrderAttribution } from "@/lib/attribution/types";
import { toLocalMoroccanPhone } from "@/lib/phone";

/**
 * تسجيل سلة "أكمل الطلب عبر واتساب" في قاعدة البيانات **قبل** فتح واتساب.
 *
 * هذا ليس createOrder: لا زبون معروفاً بعد، لا حجز مخزون، لا حدث Purchase
 * ولا CAPI — فقط دليل أن السلة وصلت، بنفس منطق exactly-once المستعمل في
 * createOrder (ON CONFLICT DO NOTHING على مفتاح فريد)، حتى لا يُسجَّل نفس
 * الضغط مرتين لا في قاعدة البيانات ولا برقمين مختلفين لنفس الزبون.
 *
 * المرجع (W-XXXXXXXX) يُشتقّ من idempotencyKey على الخادم نفسه — لا يُقرأ
 * أبداً مما يرسله المتصفح، فيبقى متطابقاً حتماً مع ما بُني منه الطلب،
 * ولا يمكن انتحاله بإرسال مرجع مختلف عن نفس المفتاح.
 */

export type CreateWhatsappLeadInput = {
  items: CartItemInput[];
  idempotencyKey: string;
  attribution?: OrderAttribution | null;
  analyticsSessionId?: string;
  /**
   * هاتف الزبون كما دخلو فالخانة قبل فتح واتساب (2026-12-01). الزر الجديد
   * كيصيفطو ديما؛ غياب الخانة (صفحة قديمة مفتوحة قبل النشر) كيبقى مقبول
   * بحال قبل. رقم غالط كيترفض: ما كنسجّلوش رقم ما يتّصلش بيه.
   */
  customerPhone?: string | null;
  /**
   * كوكيز الزائر لحظة الضغط: الموافقة، وهوية المتصفح إن وافق. تُحفظ مع
   * الـlead لأن الطلبية تُنشأ لاحقاً من لوحة الإدارة — بمتصفح المدير.
   */
  requestContext?: CreateOrderRequestContext;
};

export type CreateWhatsappLeadResult =
  | { ok: true; reference: string; isNew: boolean; phoneSaved: boolean }
  | { ok: false; errors: CreateOrderFieldError[] };

const GENERIC_ERROR: CreateWhatsappLeadResult = {
  ok: false,
  errors: [{ field: "general", message: "تعذّر تسجيل السلة حالياً." }],
};

export async function createWhatsappLead(
  input: CreateWhatsappLeadInput
): Promise<CreateWhatsappLeadResult> {
  if (!input.idempotencyKey?.trim()) {
    return { ok: false, errors: [{ field: "general", message: "طلب غير صالح." }] };
  }
  if (!input.items || input.items.length === 0) {
    return { ok: false, errors: [{ field: "items", message: "السلة فارغة." }] };
  }

  const phoneInput = input.customerPhone?.trim() ? input.customerPhone : null;
  const customerPhone = phoneInput === null ? null : toLocalMoroccanPhone(phoneInput);
  if (phoneInput !== null && customerPhone === null) {
    return {
      ok: false,
      errors: [{ field: "phone", message: "رقم الهاتف غير صحيح. مثال: 0612345678" }],
    };
  }

  const reference = orderReferenceFromKey(input.idempotencyKey);

  try {
    const { lines, rejected } = await resolveOrderLines(input.items, WHATSAPP_LEAD_LINE_RULES);

    // enforceAvailability/enforceQuantityRules معطَّلتان في
    // WHATSAPP_LEAD_LINE_RULES، فـ`rejected` تبقى عادةً فارغة؛ نضمّها مع
    // ذلك لأي حالة مستقبلية، فلا يضيع سطر وصل بحالته من resolveOrderLines.
    const allLines = [...lines, ...rejected.map((r) => r.line)];

    if (allLines.length === 0) {
      // كل المنتجات لم تعد موجودة في الكتالوج (حُذفت) — نادر، لكن سلة لا
      // نعرف عنها شيئاً لا تستحقّ سطراً في لوحة الإدارة.
      return {
        ok: false,
        errors: [{ field: "items", message: "تعذّر التعرّف على منتجات السلة." }],
      };
    }

    const subtotal = allLines.reduce((sum, line) => sum + line.lineTotal, 0);
    const itemsSnapshot = allLines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      name: line.nameSnapshot,
      sku: line.skuSnapshot,
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      lineTotal: line.lineTotal,
    }));

    const adConsent = parseAdConsent(input.requestContext?.adConsent);
    const attribution = attributionForConsent(sanitizeAttribution(input.attribution), adConsent);
    // قيد القاعدة (`*_identity_needs_consent`) يشترط موافقة صريحة لحفظ الهوية هنا،
    // حتى في نمط الرفض المتاح. معرّف النقرة يبقى في الإسناد، ومنه تُبنى `fbc`
    // لطلبية واتساب المربوطة — فلا Migration ولا خسارة للإعلان.
    const identity =
      adConsent === "granted"
        ? capiIdentityFromRequest(input.requestContext, attribution?.last ?? attribution?.first ?? null)
        : null;
    const attributionFirst = attribution?.first ? sql.json(attribution.first) : null;
    const attributionLast = attribution?.last ? sql.json(attribution.last) : null;

    // نفس السلة (نفس المفتاح) جات مرة ثانية: ما كيتزاد حتى صف. غير الهاتف
    // كيتحدّث إلا تعطى (مثلاً الزبون صحّح رقمو)، وغير ما دامت السلة ما تحوّلاتش
    // لطلبية — الطلبية المحوَّلة عندها الهاتف ديالها.
    const inserted = await sql<{ id: number; is_new: boolean; customer_phone: string | null }[]>`
      insert into public.whatsapp_leads (
        reference, idempotency_key, items, items_subtotal,
        attribution_first, attribution_last, analytics_session_id,
        capi_identity, ad_consent, customer_phone
      ) values (
        ${reference}, ${input.idempotencyKey}, ${sql.json(itemsSnapshot)}, ${subtotal},
        ${attributionFirst}, ${attributionLast}, ${input.analyticsSessionId ?? null},
        ${identity ? sql.json(identity) : null}, ${adConsent}, ${customerPhone}
      )
      on conflict (idempotency_key) do update
        set customer_phone = excluded.customer_phone
        where excluded.customer_phone is not null
          and public.whatsapp_leads.status = 'whatsapp_pending'
          and public.whatsapp_leads.customer_phone is distinct from excluded.customer_phone
      returning id, (xmax = 0) as is_new, customer_phone
    `;

    if (inserted.length > 0) {
      return {
        ok: true,
        reference,
        isNew: inserted[0].is_new,
        phoneSaved: customerPhone !== null && inserted[0].customer_phone === customerPhone,
      };
    }

    // تعارض على idempotency_key => نفس الضغطة وصلت مسبقاً (ضغط مزدوج، أو
    // رجوع للسلة وإعادة الضغط بنفس محتواها). لا صفّ جديد، ونُعيد نفس
    // المرجع — وهو نفسه على أي حال لأنه دالة حتمية لنفس المفتاح.
    const existing = await sql<{ id: number; customer_phone: string | null }[]>`
      select id, customer_phone from public.whatsapp_leads where idempotency_key = ${input.idempotencyKey} limit 1
    `;
    if (existing[0]) {
      return {
        ok: true,
        reference,
        isNew: false,
        phoneSaved: customerPhone !== null && existing[0].customer_phone === customerPhone,
      };
    }

    return GENERIC_ERROR;
  } catch (error) {
    console.error("createWhatsappLead: خطأ غير متوقع", error);
    return GENERIC_ERROR;
  }
}
