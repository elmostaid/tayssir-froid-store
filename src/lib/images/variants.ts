import { createHash } from "node:crypto";

/**
 * نسخ الصور المحسَّنة: أين تُخزَّن، وكيف يُبنى `srcset` منها.
 *
 * ## لماذا هذا الملف لا يستورد sharp إطلاقاً
 *
 * الشرط الحاكم: **لا تُحوَّل صورة مع كل زيارة.** التحويل يقع مرة واحدة: في
 * `scripts/generate-image-variants.mts` للصور المسجَّلة، أو عند أول طلب
 * لصورة رُفعت بعدها (`onDemandVariantPath`). وهذا الملف لا يفعل شيئاً سوى
 * بناء الروابط. لا قراءة قرص، لا شبكة، لا استعلام قاعدة —
 * فإضافته إلى مسار العرض تكلفتها صفر.
 *
 * ## لماذا اسم النسخة بصمةُ **محتوى** الأصل لا مساره
 *
 * كان الاسم مشتقّاً من المسار، فسقط في فحص ما قبل النشر: أصل محلي
 * يُستبدَل بنفس اسمه (`product-images-v3/TF-WM-005/TF-WM-005.jpg`) يُبقي
 * نفس اسم النسخة — فإما يبقى المانيفست يشير إلى نسخة الصورة القديمة إلى
 * الأبد، أو تُعاد كتابتها بنفس الاسم فيحتفظ المتصفح بالقديمة طوال مدة
 * الذاكرة المؤقتة.
 *
 * SHA-1 لبايتات الأصل يحلّ الحالتين معاً: محتوى جديد = اسم جديد، فلا يمكن
 * لأي ذاكرة مؤقتة أن تقدّم نسخة قديمة، وتصبح `immutable` آمنة تماماً.
 * ويبقى ما كان يضمنه المسار المجزَّأ: **ASCII بحت دائماً** (الأسماء غير
 * ASCII كانت أحد سببَي الصور المكسورة في `migration 20260815000000`)،
 * وطول ثابت. وكمكسب جانبي: صورتان متطابقتان تحت مسارين تتشاركان نسخة واحدة.
 *
 * ## لماذا لا نخمّن أن النسخة موجودة
 *
 * `<picture>` يتراجع عن صيغة لا يدعمها المتصفح، لكنه **لا يتراجع عن ملف
 * يرجع 404**. فلا يُبنى `srcset` إلا لمسار سجّل المولِّد بصمته في
 * `variant-manifest.json`، وفحص البناء (`scripts/verify-image-variants.mjs`)
 * يُسقط أي مدخل ملفّه ناقص أو أصله المحلي تغيّر. وفوق ذلك حارس وقت
 * التشغيل (`ImageFallbackScript`) لحالات 404 والشبكة والملف التالف.
 */

/**
 * العروض المولَّدة، مشتقّة من قياس حقيقي لا من عادة:
 *
 * بطاقة المنتج على الهاتف عرضها **171 CSS px** (عمودان داخل حاوية 390px
 * بفواصل 12px وهوامش 16px). على كثافة 3× — وهي كثافة هواتف أندرويد
 * الشائعة في المغرب — تحتاج **513 بكسلاً**، فـ`540` يغطّيها بهامش صغير.
 * و`360` تخدم كثافة 2× (342 بكسلاً) وتوفّر 50% إضافية على الشبكات
 * الضعيفة.
 *
 * **ولماذا لا يوجد 1080:** جُرِّب وقِيس وسقط. صورة صفحة المنتج تُعرض
 * بعرض ~390 CSS px، أي 1170 بكسلاً على كثافة 3× — فـ1080 هو المقاس
 * الصحيح نظرياً. لكن أصول المتجر أصلاً 1200×1600، فـWebP@1080 لا يُصغِّر
 * شيئاً يُذكر: القياس على أربع صور حقيقية أعطى **+11% أكبر من الأصل**
 * عند جودة 78، و**−7% فقط** عند جودة 68 (بخسارة وضوح). أي أن النسخة
 * كانت ستُثقل صفحة المنتج بدل أن تخفّفها، وتضيف ~136 MB تخزيناً بلا
 * مقابل. فصورة صفحة المنتج تبقى على أصلها كما هي اليوم بالضبط.
 */
export const VARIANT_WIDTHS = [360, 540] as const;
export type VariantWidth = (typeof VARIANT_WIDTHS)[number];

/** عروض بطاقة المنتج — الصورة الكبيرة لا لزوم لها في شبكة بطاقات. */
export const CARD_WIDTHS: readonly VariantWidth[] = [360, 540];
/** الصور المصغَّرة (120px) والسلة (80px): 360 تكفيها على أعلى كثافة. */
export const THUMB_WIDTHS: readonly VariantWidth[] = [360];

/**
 * جودة WebP لكل النسخ، ثابتة ومولَّدة عند الطلب. ليست رقماً اعتباطياً: هي
 * أدنى قيمة بقيت عندها تفاصيل قطع الغيار (أرقام المواصفات المطبوعة، أطراف
 * الوصلات، أسنان التروس) مقروءةً في الفحص البصري.
 */
export const VARIANT_WEBP_QUALITY = 78;

/** جذر النسخ المحسَّنة. ثابت لأن الحارس في مسار `/img` لا يمسّه. */
export const VARIANT_PREFIX = "/_opt";

/** بصمة الأصل: أول 16 حرفاً من SHA-1 لبايتاته. يحسبها المولِّد وحده. */
export function contentKey(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex").slice(0, 16);
}

/** مسار نسخة واحدة من بصمتها. ASCII بحت دائماً. */
export function variantPath(key: string, width: VariantWidth): string {
  return `${VARIANT_PREFIX}/${key}-${width}.webp`;
}

const BUCKET_MARKER = "/storage/v1/object/public/product-images/";

/**
 * نسخة خفيفة تُولَّد عند **أول طلب** لصورة مرفوعة لم يُسجّلها المولِّد بعد.
 *
 * ## لماذا
 * المانيفست يُكتب يدوياً، فكل صورة رُفعت بعد آخر تشغيل كانت تُقدَّم بأصلها
 * (~250 كيلوبايت) حتى في بطاقة 171px. قِيس في ديسمبر 2026: 302 صورة منشورة
 * (165 رئيسية) بلا نسخة، وهي 71% من كل طلبات `/img`.
 *
 * والتحويل يقع مرة واحدة لكل صورة ومقاس ثم يُحفظ عبر النشرات
 * (app/img/[...path]/route.ts) — لا مع كل زيارة. وآمنٌ لأن مسار الكائن فيه
 * UUID: صورة جديدة = مسار جديد = نسخة جديدة. وإن تعذّر التوليد يسقط
 * المتصفح إلى الأصل عبر `ImageFallbackScript`.
 */
export function onDemandVariantPath(storagePath: string, width: VariantWidth): string | null {
  const index = storagePath.indexOf(BUCKET_MARKER);
  if (index === -1) return null;
  const objectPath = storagePath.slice(index + BUCKET_MARKER.length);
  // نفس شكل القائمة البيضاء في المسار: مجلد ثم UUID وامتداد صورة. غير ذلك لا
  // يُعلَن له رابط، لأن `<picture>` لا يتراجع عن 404.
  if (!/^[a-z0-9/-]+\/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$/i.test(objectPath)) return null;
  return `/img/w${width}/${objectPath}`;
}

/** رابط نسخة واحدة: الثابتة إن سُجّلت، وإلا المولَّدة عند الطلب، وإلا `null`. */
export function webpVariantUrl(
  storagePath: string,
  variants: ReadonlyMap<string, string>,
  width: VariantWidth
): string | null {
  const key = variants.get(storagePath);
  return key ? variantPath(key, width) : onDemandVariantPath(storagePath, width);
}

/**
 * `srcset` لنسخ WebP، أو `null` إن لم تكن للأصل نسخة ممكنة.
 *
 * `variants` تربط المسار كما هو في `product_images.storage_path` ببصمة
 * محتواه. `null` ليس خطأً: أصلٌ محلي لم يُعالَج بعد يُعرض كما هو.
 */
export function webpSrcSet(
  storagePath: string,
  variants: ReadonlyMap<string, string>,
  widths: readonly VariantWidth[] | null = CARD_WIDTHS
): string | null {
  if (!widths || widths.length === 0) return null;
  const urls = widths.map((w) => webpVariantUrl(storagePath, variants, w));
  if (urls.some((url) => url === null)) return null;
  return widths.map((w, i) => `${urls[i]} ${w}w`).join(", ");
}
