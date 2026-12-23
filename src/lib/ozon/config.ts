/**
 * إعدادات ربط OzonExpress — خادم فقط (المتغيّرات بلا NEXT_PUBLIC_، فلا تصل
 * حزمة المتصفح أبداً). لا تستورد هذا الملف من مكوّن "use client".
 *
 * OZON_MODE هو مفتاح الأمان الوحيد:
 *   off       لا شيء يتصل، واللوحة مخفية (الافتراضي حين يغيب المتغيّر).
 *   mock      OzonExpress وهمي داخل قاعدتنا — **ممنوع في الإنتاج**: يُقرأ off.
 *   readonly  المدن والتتبع والبحث عن طرد فقط؛ الإنشاء معطّل في الكود.
 *   live      إنشاء طرود حقيقية — **في الإنتاج وحده**: خارجه يُقرأ readonly،
 *             فلا Preview ولا جهاز محلي ينشئ طرداً حقيقياً.
 */
export type OzonMode = "off" | "mock" | "readonly" | "live";

const MODES: readonly OzonMode[] = ["off", "mock", "readonly", "live"];

export function ozonMode(env: NodeJS.ProcessEnv = process.env): OzonMode {
  const raw = (env.OZON_MODE ?? "off").trim().toLowerCase() as OzonMode;
  const mode = MODES.includes(raw) ? raw : "off";
  const production = env.VERCEL_ENV === "production";
  if (mode === "mock" && production) return "off";
  if (mode === "live" && !production) return "readonly";
  return mode;
}

/** الإنشاء (طرود وبونات) مسموح فقط في الوهمي، أو الحقيقي في الإنتاج. */
export function canCreateParcels(mode: OzonMode): boolean {
  return mode === "mock" || mode === "live";
}

/**
 * من يُسمح بإنشاء طرود حقيقية له في live:
 *   - OZON_LIVE_ORDERS="TF-2026-0694,TF-2026-0700": هذه الطلبيات فقط (مرحلة التجربة).
 *   - OZON_LIVE_ORDERS="*": أي طلبية مؤهَّلة (مؤكَّدة/قيد التجهيز، مخزون محجوز، مصاريف
 *     محدَّدة، هاتف صالح، بلا إرسالية سابقة) — ولكن دائماً بضغطة المالك على زر الإنشاء
 *     في صفحة الطلبية، مع خطوة تأكيد. لا شيء يُنشأ تلقائياً.
 *   - فارغ أو غائب: لا إنشاء حقيقي إطلاقاً، حتى ولو كان الوضع live.
 * الوهمي غير مقيَّد.
 */
export const ALL_ELIGIBLE_ORDERS = "*";

export function livePilotOrders(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.OZON_LIVE_ORDERS ?? "")
    .split(/[,\s]+/)
    .map((v) => v.trim().toUpperCase())
    .filter((v) => v === ALL_ELIGIBLE_ORDERS || /^TF-\d{4}-[A-Z0-9]{3,12}$/.test(v));
}

export function liveForAllEligible(env: NodeJS.ProcessEnv = process.env): boolean {
  return livePilotOrders(env).includes(ALL_ELIGIBLE_ORDERS);
}

export function canCreateForOrder(mode: OzonMode, orderNumber: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (mode === "mock") return true;
  if (mode !== "live") return false;
  const list = livePilotOrders(env);
  return list.includes(ALL_ELIGIBLE_ORDERS) || list.includes(orderNumber.trim().toUpperCase());
}

export type OzonCredentials = { customerId: string; apiKey: string };

/** المفاتيح الحقيقية — تُقرأ فقط لـreadonly/live. */
export function ozonCredentials(env: NodeJS.ProcessEnv = process.env): OzonCredentials | null {
  const customerId = env.OZON_CUSTOMER_ID?.trim();
  const apiKey = env.OZON_API_KEY?.trim();
  if (!customerId || !apiKey || !/^\d{1,12}$/.test(customerId)) return null;
  return { customerId, apiKey };
}

/** قرارات صاحب المشروع (21 ديسمبر 2026) — ثابتة لكل طرد. */
export const OZON_PARCEL_DEFAULTS = {
  nature: "Pièces détachées électroménager",
  /** 0 = ramassage من محلنا (المخزون عندنا، لا عند OzonExpress). */
  stock: 0,
  /** 1 = يُسمح للزبون بفتح الطرد ومعاينة السلعة قبل الأداء. */
  open: 1,
  fragile: 0,
  replace: 0,
} as const;

export const MAX_PARCELS_PER_ORDER = 20;
