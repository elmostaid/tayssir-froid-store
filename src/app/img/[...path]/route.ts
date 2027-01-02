import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { CAMPAIGN_OBJECT_PATH_RE } from "@/lib/campaignImages";
import { FEATURED_OBJECT_PATH_RE } from "@/lib/featuredDisplayImages";
import { SECTION_IMAGE_PATH_RE } from "@/lib/campaignSections";
import { VARIANT_WIDTHS, VARIANT_WEBP_QUALITY, type VariantWidth } from "@/lib/images/variants";

/**
 * تقديم صور المنتجات المرفوعة من نطاق الموقع نفسه بدل رابط Supabase المباشر.
 *
 * السبب مقيس لا مفترَض: Supabase على الخطة الحالية تُرجع كل كائن عام
 * بترويسة `cache-control: no-cache` مهما ضبطنا `cacheControl` عند الرفع
 * (تحقّقنا: البيانات الوصفية للكائن تحمل max-age=31536000 فعلاً، بينما
 * الاستجابة العامة تبقى no-cache — احترام تلك القيمة ميزة مدفوعة). النتيجة
 * أن الزبون العائد يُعيد تنزيل كل صورة من الصفر في كل زيارة.
 *
 * هنا نتحكّم في الترويسة بأنفسنا. `immutable` آمنة تماماً لأن اسم كل ملف
 * UUID عشوائي يُولَّد عند الرفع: تبديل صورة منتج يُنتج مساراً جديداً كلياً،
 * فلا يمكن لأي زبون أن يبقى عالقاً على صورة قديمة.
 *
 * مكسب إضافي على الشبكات الضعيفة: تختفي رحلة DNS/TLS كاملة إلى نطاق ثالث،
 * وتُقدَّم الصور من نفس الاتصال المفتوح أصلاً للموقع، ومن حافة Vercel
 * القريبة بدل مخزن في ستوكهولم.
 */

export const runtime = "nodejs";

/** اتفاقية الرفع الوحيدة: {productId}/{UUID}.{ext} — أي شيء آخر يُرفَض. */
const OBJECT_PATH_RE =
  /^\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$/i;

/**
 * وصور بطاقات الحملات `campaign/{page}-{type}/{UUID}.ext` (lib/campaignImages.ts)،
 * وصور العرض في «الأكثر طلباً» `featured/{productId}/{UUID}.ext`،
 * وصور عرض أقسام مكينات الصابون `campaign-products/{page}-{type}/{productId}/{UUID}.ext`.
 */
function isAllowedObjectPath(objectPath: string): boolean {
  return (
    OBJECT_PATH_RE.test(objectPath) ||
    CAMPAIGN_OBJECT_PATH_RE.test(objectPath) ||
    FEATURED_OBJECT_PATH_RE.test(objectPath) ||
    SECTION_IMAGE_PATH_RE.test(objectPath)
  );
}

const CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/**
 * ## لماذا لا يُعاد الجلب من Supabase كل مرة
 *
 * حافة Vercel تحتفظ بالصورة، لكن لكل منطقة ذاكرتها، وتفرغ مع كل نشر. فكانت
 * نفس الصورة تُجلب من Supabase حتى 227 مرة في 30 يوماً (8.2 غيغابايت لمخزن
 * حجمه 176 ميغابايت)، وهو ما تجاوز حصة Cached Egress المجانية.
 *
 * الآن تُحفظ بايتات الأصل في ذاكرة البيانات (Data Cache) التي تبقى بين
 * المناطق والنشرات: جلبٌ واحد من Supabase لكل صورة ما دامت محفوظة. المحتوى
 * لا يتغيّر تحت نفس المسار (UUID)، فلا حاجة لإبطالها.
 */
const IMMUTABLE = "public, max-age=31536000, s-maxage=31536000, immutable";

type Original = { bytes: ArrayBuffer; contentType: string };

const VARIANT_SEGMENT = new Map<string, VariantWidth>(VARIANT_WIDTHS.map((w) => [`w${w}`, w]));

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const { path } = await params;
  // `/img/w540/{المسار}` نسخة خفيفة، و`/img/{المسار}` الأصل كما رُفع.
  // العروض قائمة مغلقة: لا يستطيع أحد طلب مقاسات لا نهائية.
  const width = VARIANT_SEGMENT.get(path[0]);
  const objectPath = (width ? path.slice(1) : path).join("/");

  // فحص صارم بقائمة بيضاء: هذا المسار لا يجلب إلا كائناً يطابق اتفاقية
  // الرفع داخل bucket واحد معروف — فلا يمكن استعماله لجلب أي عنوان آخر.
  if (!isAllowedObjectPath(objectPath)) {
    return new NextResponse(null, { status: 404 });
  }

  if (width) {
    try {
      const webp = Buffer.from(await cachedVariant(objectPath, width), "base64");
      return new NextResponse(new Uint8Array(webp), {
        headers: { "Content-Type": "image/webp", "Cache-Control": IMMUTABLE },
      });
    } catch {
      // الأصل غير موجود أو تعذّر تحويله: 404 بلا تخزين، والمتصفح يسقط إلى
      // الأصل (ImageFallbackScript).
      return new NextResponse(null, { status: 404 });
    }
  }

  const original = await fetchOriginal(objectPath);
  if (!original) return new NextResponse(null, { status: 404 });
  return new NextResponse(original.bytes, {
    status: 200,
    headers: { "Content-Type": original.contentType, "Cache-Control": IMMUTABLE },
  });
}

/**
 * التحويل مرة واحدة لكل صورة ومقاس، ونتيجته محفوظة عبر النشرات. يرمي عند
 * الفشل عمداً: `unstable_cache` لا تحفظ نتيجة رمت، فلا يُثبَّت عطل عابر.
 */
const cachedVariant = unstable_cache(
  async (objectPath: string, width: VariantWidth): Promise<string> => {
    const original = await fetchOriginal(objectPath);
    if (!original) throw new Error("image not found");
    const { default: sharp } = await import("sharp");
    // نفس إعدادات scripts/generate-image-variants.mts بالحرف: تدوير EXIF،
    // بلا قصّ ولا تكبير، وبلا ICC (VP8 بسيطة تعمل على الأجهزة القديمة).
    const webp = await sharp(original.bytes)
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: VARIANT_WEBP_QUALITY, effort: 5 })
      .toBuffer();
    return webp.toString("base64");
  },
  ["img-variant-v1"],
  { revalidate: false }
);

async function fetchOriginal(objectPath: string): Promise<Original | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  if (!supabaseUrl) return null;

  const primary = await fetchObject(supabaseUrl, objectPath);
  if (primary) return primary;

  // مخزن احتياطي للقراءة فقط — للمعاينة وحدها، ولا يُضبط في الإنتاج.
  //
  // لماذا وُجد: هذا المسار يتجاهل النطاق المخزَّن في `storage_path` ويُعيد
  // بناء الرابط من NEXT_PUBLIC_SUPABASE_URL الخاص بالبيئة الجارية. وهو
  // الصواب في الإنتاج، لكنه في المعاينة يبحث عن الكائن في مخزن المعاينة —
  // وهو شبه فارغ (5 كائنات مقابل 471 في الإنتاج) لأن صفوف قاعدة المعاينة
  // نُسخت من الإنتاج بينما كائنات التخزين لم تُنسخ. فكل صورة رُفعت عبر
  // Supabase تظهر مكسورة في المعاينة وسليمة في الإنتاج.
  //
  // فالمتغيّر يسمح للمعاينة وحدها بقراءة نفس الصور العامة من مخزن الإنتاج.
  // وهي صور منتجات عامة تُقدَّم أصلاً لكل زائر على الموقع الحيّ — لا بيانات
  // زبناء ولا أي شيء خاص. والقراءة فقط: لا كتابة ولا نسخ ولا تعديل لأي
  // كائن أو صفّ في الإنتاج.
  //
  // وفي الإنتاج المتغيّر غير مضبوط، فالشرط التالي يُرجع 404 مباشرةً —
  // أي أن سلوك الإنتاج لا يتغيّر إطلاقاً، ولا طلب إضافي يقع.
  const fallbackUrl = process.env.IMAGE_FALLBACK_SUPABASE_URL?.replace(/\/+$/, "");
  if (!fallbackUrl || fallbackUrl === supabaseUrl) return null;
  return fetchObject(fallbackUrl, objectPath);
}

/** جلب كائن واحد من مخزن مُعطى. `null` = غير موجود أو تعذّر الوصول. */
async function fetchObject(baseUrl: string, objectPath: string): Promise<Original | null> {
  try {
    const upstream = await fetch(
      `${baseUrl}/storage/v1/object/public/product-images/${objectPath}`,
      {
        // يُحفظ الجواب الناجح وحده؛ الخطأ لا يُخزَّن.
        cache: "force-cache",
        // مهلة صريحة: بدونها، تعثّر Supabase يُعلّق هذه الدالة بلا نهاية —
        // نفس فئة العطل التي أصلحناها في safeQuery. الصورة تسقط بهدوء
        // (404) بدل أن تحجز نسخة خادم.
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!upstream.ok) return null;
    const extension = objectPath.split(".").pop()!.toLowerCase();
    return {
      bytes: await upstream.arrayBuffer(),
      contentType: upstream.headers.get("content-type") ?? CONTENT_TYPES[extension],
    };
  } catch {
    return null;
  }
}
