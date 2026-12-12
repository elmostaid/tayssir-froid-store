import { cache } from "react";
import { unstable_cache } from "next/cache";
import { dbGuard, sql } from "@/lib/db";
import { SECTION_SETTINGS_KEY, parseSectionConfig, type SectionConfig } from "@/lib/campaignSections";
import {
  FEATURED_IMAGES_SETTINGS_KEY,
  parseFeaturedDisplayImages,
  type FeaturedDisplayImages,
} from "@/lib/featuredDisplayImages";
import {
  CAMPAIGN_IMAGES_SETTINGS_KEY,
  parseCampaignImageOverrides,
  type CampaignImageOverrides,
} from "@/lib/campaignImages";
import {
  CATALOG_TAG,
  CATALOG_REVALIDATE_SECONDS,
  isMissingCacheContext,
} from "@/lib/queries/catalogCache";
import { DEFAULT_WEB_MIN_ORDER_TRIAL, parseWebMinOrderTrial, type WebMinOrderTrial } from "@/lib/orders/minOrderTrial";

export type StoreSettings = {
  minOrderAmountMad: number;
  /** تجربة الحد الأدنى لطلبيات الموقع وحدها — مطفأة افتراضياً (lib/orders/minOrderTrial.ts). */
  webMinOrderTrial: WebMinOrderTrial;
  deliveryFeePerCartonMad: number;
  whatsappNumber: string;
  storeCity: string;
  storeName: string;
  // القالب المستعمل فقط لرسالة واتساب "من الإدارة إلى الزبون" المرتبطة
  // بطلب محدَّد (CopyBonButton/زر واتساب الزبون فصفحة تفاصيل الطلب) —
  // {orderNumber} و{storeName} يُستبدَلان فعلياً وقت البناء. لا علاقة له
  // برسالة الطلب التي يبنيها الزبون نفسه عند إتمام الشراء (تلك رسالة مُولَّدة
  // ببيانات السلة الكاملة، وليست قالب نص بسيط قابل للتحرير هنا).
  whatsappOrderMessageTemplate: string;
  // متوقف = لا يمكن إتمام أي طلب جديد (الدفع عند الاستلام هو الطريقة
  // الوحيدة المتوفرة فعلياً فهذا المشروع، فتعطيله يعني إيقاف استقبال طلبات
  // جديدة مؤقتاً — انظر الشرح الكامل فـ CheckoutClient.tsx وcreateOrder.ts).
  codEnabled: boolean;
};

// قيم احتياطية فقط في حال غاب مفتاح ما استثنائياً من جدول settings، أو فشل
// الاتصال بالكامل (عبر safeQuery فكل صفحات الواجهة العامة) — المصدر الحقيقي
// دائماً هو قاعدة البيانات وليس هذه الثوابت. مُصدَّرة حتى تُستعمل كقيمة
// fallback واحدة موحَّدة فكل مكان يستدعي getSettings() عبر safeQuery، بدل
// تكرار نفس الكائن بحقوله السبعة فكل ملف.
export const FALLBACK_SETTINGS: StoreSettings = {
  minOrderAmountMad: 1000,
  // تعذّر القراءة = لا حد أدنى: لا نمنع زبوناً بسبب عطل مؤقت.
  webMinOrderTrial: { ...DEFAULT_WEB_MIN_ORDER_TRIAL },
  // قيمة داخلية لا يراها زبون: لم يعد أي نصّ أو مبلغ في واجهة المتجر
  // مشتقّاً منها بعد سياسة «التوصيل متوفّر ومصاريفه تُحدَّد عند التأكيد»
  // (انظر lib/delivery.ts). تبقى هنا لأن الإعداد نفسه باقٍ في القاعدة
  // وفي لوحة الإدارة، وحذفه من النوع كان سيكسر قراءته بلا فائدة.
  deliveryFeePerCartonMad: 0,
  whatsappNumber: "+212722083458",
  storeCity: "مراكش - حي المحاميد",
  storeName: "Tayssir Froid",
  whatsappOrderMessageTemplate: "مرحباً، بخصوص طلبكم رقم {orderNumber} في {storeName}.",
  codEnabled: true,
};

// مُغلَّفة بـcache() (تخزين مؤقَّت لعمر الطلب الواحد من React) — SiteHeader
// وSiteFooter وكل صفحة عامة (وبعض صفحات الإدارة) يستدعون getSettings()
// مستقلّين عن بعضهم؛ بدون هذا، عرض صفحة واحدة (مثلاً /category/x) كان
// يُنفِّذ استعلام settings المتطابق 3 مرات فعلياً (SiteHeader + SiteFooter
// + الصفحة نفسها). نفس النتيجة بالضبط فكل مرة، فقط استعلام واحد فعلي بدل
// عدة — يقلّل عدد الاتصالات المتزامنة اللازمة لكل زيارة، وهو أحد أسباب
// تراكم التأخير عند تدهور قاعدة البيانات (انظر db.ts لشرح statement_timeout،
// السبب الجذري الأساسي للعطل).
// إضافة إلى cache() أعلاه (طلب واحد)، نُخزِّن النتيجة عبر الطلبات كلها:
// هذا الاستعلام كان الأكثر تكراراً على الإطلاق في القاعدة (4,414 استدعاءً)
// رغم أن جدول settings سبعة صفوف لا تتغيّر إلا حين يُعدّلها المدير. يشترك
// في نفس وسم الكتالوج، فإجراء الإعدادات (الذي يستدعي revalidateCatalog)
// يُظهر أي تعديل فوراً.
const runSettingsQuery = async () => sql<{ key: string; value: unknown }[]>`
  select key, value from public.settings
`;

// الفحص داخل الدالة المُخزَّنة لنفس السبب المشروح في catalog.ts: تجديد
// الكاش في الخلفية يُنفِّذها Next خارج أي نداء لـsafeQuery، فلا يمرّ من
// الفحص إن كان خارجها.
const cachedSettings = unstable_cache(
  async () => {
    await dbGuard.ensureLive();
    return runSettingsQuery();
  },
  ["store-settings"],
  {
    tags: [CATALOG_TAG],
    revalidate: CATALOG_REVALIDATE_SECONDS,
  }
);

// نفس المعالجة المشروحة في catalog.ts: خارج سياق Next.js (اختبارات التكامل،
// سكريبتات tsx) لا يوجد مخزن مؤقّت، فننفّذ الاستعلام مباشرة بدل أن تسقط
// العملية. createOrder يقرأ الإعدادات (cod_enabled، الحد الأدنى) فهذا المسار
// يمرّ فعلياً في اختبارات الطلبات.
async function querySettings() {
  try {
    return await cachedSettings();
  } catch (error) {
    if (isMissingCacheContext(error)) return runSettingsQuery();
    throw error;
  }
}

/**
 * صور بطاقات الحملات اليدوية — من نفس صفوف `settings` المخزَّنة مؤقتاً،
 * فلا استعلام إضافي على زيارة صفحة الحملة.
 */
export const getCampaignImageOverrides = cache(async (): Promise<CampaignImageOverrides> => {
  const rows = await querySettings();
  const row = rows.find((candidate) => candidate.key === CAMPAIGN_IMAGES_SETTINGS_KEY);
  return parseCampaignImageOverrides(row?.value);
});

/**
 * نفس القراءة بلا أي كاش — للوحة الإدارة وحدها: بعد الحفظ يجب أن يرى
 * المدير الصورة الجديدة فوراً، لا بعد دقيقة.
 */
export async function getCampaignImageOverridesFresh(): Promise<CampaignImageOverrides> {
  const [row] = await sql<{ value: unknown }[]>`
    select value from public.settings where key = ${CAMPAIGN_IMAGES_SETTINGS_KEY}
  `;
  return parseCampaignImageOverrides(row?.value);
}

/** منتجات أقسام صفحة مكينات الصابون — من صفوف الإعدادات المخزَّنة مؤقتاً. */
export const getCampaignSections = cache(async (): Promise<SectionConfig> => {
  const rows = await querySettings();
  const row = rows.find((candidate) => candidate.key === SECTION_SETTINGS_KEY);
  return parseSectionConfig(row?.value);
});

/** نفس القراءة بلا كاش — للوحة الإدارة. */
export async function getCampaignSectionsFresh(): Promise<SectionConfig> {
  const [row] = await sql<{ value: unknown }[]>`
    select value from public.settings where key = ${SECTION_SETTINGS_KEY}
  `;
  return parseSectionConfig(row?.value);
}

/** صور العرض في «الأكثر طلباً» — من صفوف الإعدادات المخزَّنة مؤقتاً. */
export const getFeaturedDisplayImages = cache(async (): Promise<FeaturedDisplayImages> => {
  const rows = await querySettings();
  const row = rows.find((candidate) => candidate.key === FEATURED_IMAGES_SETTINGS_KEY);
  return parseFeaturedDisplayImages(row?.value);
});

/** نفس القراءة بلا كاش — للوحة الإدارة بعد الحفظ مباشرة. */
export async function getFeaturedDisplayImagesFresh(): Promise<FeaturedDisplayImages> {
  const [row] = await sql<{ value: unknown }[]>`
    select value from public.settings where key = ${FEATURED_IMAGES_SETTINGS_KEY}
  `;
  return parseFeaturedDisplayImages(row?.value);
}

export const getSettings = cache(async (): Promise<StoreSettings> => {
  const rows = await querySettings();
  const map = new Map(rows.map((row) => [row.key, row.value]));

  return {
    minOrderAmountMad: Number(
      map.get("min_order_amount_mad") ?? FALLBACK_SETTINGS.minOrderAmountMad
    ),
    webMinOrderTrial: parseWebMinOrderTrial(map.get("web_min_order_trial")),
    deliveryFeePerCartonMad: Number(
      map.get("delivery_fee_per_carton_mad") ??
        FALLBACK_SETTINGS.deliveryFeePerCartonMad
    ),
    whatsappNumber: String(
      map.get("whatsapp_number") ?? FALLBACK_SETTINGS.whatsappNumber
    ),
    storeCity: String(map.get("store_city") ?? FALLBACK_SETTINGS.storeCity),
    storeName: String(map.get("store_name") ?? FALLBACK_SETTINGS.storeName),
    whatsappOrderMessageTemplate: String(
      map.get("whatsapp_order_message_template") ??
        FALLBACK_SETTINGS.whatsappOrderMessageTemplate
    ),
    codEnabled: Boolean(
      map.has("cod_enabled") ? map.get("cod_enabled") : FALLBACK_SETTINGS.codEnabled
    ),
  };
});
