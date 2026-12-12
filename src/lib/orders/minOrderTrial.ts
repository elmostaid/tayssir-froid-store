/**
 * تجربة الحد الأدنى لطلبيات الموقع (قرار 2026-12-13) — منطق نقي.
 *
 * - على **مجموع المنتجات** في طلبية الموقع وحدها (بلا توصيل).
 * - لا تمسّ الطلبيات اليدوية ولا طلبيات واتساب ولا تحويل طلبات واتساب: تلك
 *   تمرّ من createManualOrder/convertWhatsappLead، لا من createOrder.
 * - الحد الأدنى لكمية كل منتج يبقى كما هو (resolveLines) — هذا شرط إضافي.
 * - **مطفأة افتراضياً.** التشغيل قرار منفصل من صفحة الإعدادات، بمدة محددة
 *   (4 أسابيع افتراضياً) حتى تُقاس النتيجة بفترة مقارنة مساوية.
 * - لا علاقة لها بـ min_order_amount_mad (مسطرة تحليلات قديمة لم تعد حاجزاً).
 */

export type WebMinOrderTrial = {
  enabled: boolean;
  amountMad: number;
  startedOn: string | null;
  endsOn: string | null;
};

export const DEFAULT_WEB_MIN_ORDER_TRIAL: WebMinOrderTrial = {
  enabled: false,
  amountMad: 200,
  startedOn: null,
  endsOn: null,
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseWebMinOrderTrial(value: unknown): WebMinOrderTrial {
  if (!value || typeof value !== "object") return { ...DEFAULT_WEB_MIN_ORDER_TRIAL };
  const v = value as Record<string, unknown>;
  const amount = Number(v.amountMad);
  return {
    enabled: v.enabled === true,
    amountMad: Number.isFinite(amount) && amount > 0 && amount <= 100_000 ? amount : DEFAULT_WEB_MIN_ORDER_TRIAL.amountMad,
    startedOn: typeof v.startedOn === "string" && DAY.test(v.startedOn) ? v.startedOn : null,
    endsOn: typeof v.endsOn === "string" && DAY.test(v.endsOn) ? v.endsOn : null,
  };
}

/** الحد الساري اليوم، أو null (مطفأة، أو لم تبدأ، أو انتهت مدتها). */
export function activeWebMinimum(trial: WebMinOrderTrial, today: string): number | null {
  if (!trial.enabled) return null;
  if (trial.startedOn && today < trial.startedOn) return null;
  if (trial.endsOn && today > trial.endsOn) return null;
  return trial.amountMad;
}

export function belowMinimumMessage(minimum: number, subtotal: number): string {
  const fmt = (n: number) => new Intl.NumberFormat("ar-MA", { maximumFractionDigits: 2 }).format(n);
  return `الحد الأدنى لطلب الموقع ${fmt(minimum)} درهم لمجموع المنتجات. باقي لك ${fmt(Math.max(minimum - subtotal, 0))} درهم — أو اطلب مباشرة عبر واتساب.`;
}
