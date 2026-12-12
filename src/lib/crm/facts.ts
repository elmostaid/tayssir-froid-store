/**
 * الوقائع التي يُبنى عليها كل التحليل التجاري: طلبية، وسطر طلبية.
 *
 * ملف نقي (بلا قاعدة بيانات) يُستورد من الخادم والاختبارات. المبالغ بالسنتيم
 * (أعداد صحيحة) حتى لا تنحرف المجاميع بأخطاء الفاصلة العائمة، ثم تُعرض
 * بالدرهم. نفس تعريفات لوحة التقارير الحالية (getProfitSummary):
 *
 * - **المبيعات المحققة** = items_subtotal للطلبيات «مسلّمة» وحدها.
 * - **تكلفة الشراء** = الكمية × (لقطة ثمن الشراء وقت الطلب، وإلا ثمن المتغير،
 *   وإلا ثمن المنتج الحالي، وإلا 0). الطلبية التي ينقصها سطر بلا لقطة تُعلَّم
 *   «تقديرية» (fullSnapshot=false) ولا يُخفى ذلك.
 * - **الربح الخام** = المبيعات المحققة − تكلفة الشراء. لا توصيل ولا مصاريف.
 * - **المرسلة** («shipped») مفتوحة: لا تدخل المبيعات المحققة، تُعرض وحدها.
 * - الطلبيات المؤرشفة تُحتسب حسب حالتها تماماً كغيرها.
 * - **تكلفة التوصيل** مرة واحدة فقط: رسوم الناقل من التسوية الفعّالة إن
 *   وُجدت، وإلا التكلفة المدخلة يدوياً، وإلا «غير معروفة» (null) — لا صفر.
 */

export type OrderStatusValue =
  | "new" | "needs_review" | "contacted" | "confirmed" | "preparing" | "shipped" | "delivered" | "cancelled" | "returned";

export const OPEN_STATUSES: readonly OrderStatusValue[] = [
  "new", "needs_review", "contacted", "confirmed", "preparing", "shipped",
];

export function isOpenStatus(status: string): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status);
}

export type OrderFact = {
  id: number;
  orderNumber: string;
  status: OrderStatusValue;
  source: string;
  createdAt: string;
  /** يوم الطلبية بتوقيت الدار البيضاء (YYYY-MM-DD). */
  day: string;
  itemsCents: number;
  cogsCents: number;
  fullSnapshot: boolean;
  deliveryFeeCents: number;
  deliveryCostCents: number | null;
  deliveryCostSource: "carrier" | "manual" | null;
  archived: boolean;
  customerName: string;
  cityRaw: string;
  phoneKey: string | null;
  /** الرقم كما هو — يُستعمل فقط حين لا مفتاح له (رقم غير صالح). */
  phoneRaw: string;
  cancellationReason: string | null;
};

export type LineFact = {
  orderId: number;
  productId: number | null;
  sku: string;
  name: string;
  categoryId: number | null;
  categoryName: string;
  quantity: number;
  salesCents: number;
  cogsCents: number;
};

export const toCents = (value: string | number | null | undefined): number =>
  value === null || value === undefined || value === "" ? 0 : Math.round(Number(value) * 100);

export const centsToMad = (cents: number): number => cents / 100;

/** عدد الأيام بين يومين (YYYY-MM-DD): to − from. */
export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

export function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

/** اليوم الحالي بتوقيت الدار البيضاء. */
export function casablancaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Casablanca",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** فترة تحليل: أيام شاملة [from, to]، أو بلا حدود. */
export type DayRange = { from: string | null; to: string | null };

export function inRange(day: string, range: DayRange): boolean {
  return (range.from === null || day >= range.from) && (range.to === null || day <= range.to);
}
