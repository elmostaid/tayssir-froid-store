import type { NextConfig } from "next";
import { adminResumeRewrites } from "./src/lib/auth/adminResumeRewrites";

// next/image يرفض عرض أي صورة من مضيف خارجي غير مُدرَج صراحةً فـ
// remotePatterns (يرمي استثناءً وقت التصيير — بالضبط سبب "Server Error"
// المُبلَّغ عنه فـ/admin/products بعد ظهور أول صورة من Supabase Storage
// الحقيقي). نشتق النطاق تلقائياً من NEXT_PUBLIC_SUPABASE_URL نفسه (نفس
// المتغيّر الذي يبني عليه resolveProductImageUrl الرابط العام) بدل تكراره
// يدوياً؛ فارغ محلياً حيث لا يوجد هذا المتغيّر، فلا يتغيّر شيء فالتطوير
// المحلي (الصور المحلية لا تحتاج remotePatterns أصلاً).
function supabaseStorageRemotePattern(): NonNullable<NextConfig["images"]>["remotePatterns"] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return [];
  try {
    const { hostname } = new URL(url);
    return [
      {
        protocol: "https",
        hostname,
        pathname: "/storage/v1/object/public/**",
      },
    ];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  // قارئ فواتير التوصيل (pdfjs-dist) يُحمَّل بـrequire عادي على الخادم بدل
  // تجميعه: الحزمة تحمّل وحدة الـworker ديناميكياً، والتجميع يكسر ذلك.
  // توليد PDF (البون والوصل): puppeteer-core و@sparticuz/chromium حتى هما
  // بلا تجميع — chromium كيفك ملف المتصفح المضغوط من bin/ وقت التشغيل.
  serverExternalPackages: ["pdfjs-dist", "puppeteer-core", "@sparticuz/chromium"],
  // مسارات توليد PDF كتقرا الخط واللوغو بـpath.join(process.cwd(), ...) وقت
  // التشغيل، والمتصفح المضغوط (bin/) ما كيتلقاش بالتتبّع التلقائي — كنضمنو
  // تضمينهم صراحةً، غير فهاد جوج الدوال. المفاتيح globs (picomatch): «[id]»
  // بلا escape كيتقرا مجموعة حروف وما كيطابق حتى مسار.
  outputFileTracingIncludes: {
    "/admin/**/orders/\\[id\\]/picking-slip.pdf": [
      "./src/lib/pdf/fonts/**/*",
      "./public/brand/**/*",
      "./node_modules/@sparticuz/chromium/bin/**/*",
    ],
    "/order/\\[reference\\]/receipt.pdf": [
      "./src/lib/pdf/fonts/**/*",
      "./public/brand/**/*",
      "./node_modules/@sparticuz/chromium/bin/**/*",
    ],
  },
  images: {
    // صور المنتجات القديمة محلية داخل public/product-images وتمر عبر مُحسِّن
    // next/image بدون أي remotePatterns لأنها مسارات محلية. الصور المرفوعة
    // حديثاً إلى bucket "product-images" الحقيقي فـSupabase Storage تحتاج
    // مضيفها مُدرَجاً هنا — يُضاف تلقائياً أعلاه.
    remotePatterns: supabaseStorageRemotePattern(),
    // ⚠️ تاريخ هذا الإعداد (السبب الجذري الحقيقي والمؤكَّد — مهم قبل أي
    // تغيير آخر):
    // السبب الحقيقي وراء كل صور مكسورة متقطّعة منذ بداية هذا التحقيق (على
    // الأجهزة القديمة، ثم بعد تفعيل Desktop mode، ثم بالجملة على الصفحة
    // الرئيسية) هو خطأ حقيقي من Vercel نفسها: 402 PAYMENT_REQUIRED, code
    // OPTIMIZED_IMAGE_REQUEST_PAYMENT_REQUIRED — حساب Vercel تجاوز الحد
    // المسموح لخدمة تحسين الصور المدفوعة (/_next/image). هذا يفسّر التذبذب
    // (بعض الطلبات كانت تنجح ضمن الحد المتبقي/من ذاكرة مؤقتة، وبعضها يُرفض)
    // أفضل من أي فرضية سابقة (صيغة ملفات، تذبذب تحت الحمل، cache قديم).
    //
    // unoptimized: true يُلغي كامل الاعتماد على تلك الخدمة المدفوعة —
    // <Image> يُصيَّر كوسم <img> عادي يشير مباشرة لملف public/ الأصلي، فلا
    // يوجد أي طلب لـ/_next/image يمكن أن يُرفض بـ402 إطلاقاً. هذا الحل
    // الدائم الصحيح، وليس إجراءً مؤقتاً — بشرط واحد: أن تكون الملفات
    // الأصلية خفيفة أصلاً (راجع النقطة التالية).
    //
    // ⚠️ خطر متبقٍّ يجب إغلاقه قريباً: صور دفعة product-images-v3 (والمصادر
    // الأقدم) لا تزال PNG أصلية ضخمة فقاعدة البيانات الحالية (متوسط ~1.5
    // ميغابايت، حتى 3+ ميغابايت) لأن migration استبدالها بنسخ JPEG خفيفة
    // (~170 كيلوبايت، جاهزة أصلاً فـsupabase/migrations/20260815000000_*.sql)
    // لم تُطبَّق بعد على قاعدة الإنتاج (عبر supabase db push). بدونها، صفحة
    // تصنيف كبيرة (77+ منتج) تبقى ثقيلة على شبكات ضعيفة رغم عدم كسر أي
    // صورة. تطبيق تلك migration هو ما يُكمِّل الحل: صور صغيرة + بلا اعتماد
    // على خدمة مدفوعة معاً، بلا أي مقايضة متبقية.
    unoptimized: true,
  },

  // نسخ WebP ملفات ثابتة يقدّمها CDN مباشرة، ولا يقرؤها أي كود خادم من القرص
  // (`/_opt` بادئة رابط فقط). لكن تتبّع الملفات يُدخل public/ كله في دوال
  // صفحات منتجات لوحة الإدارة، بسبب `path.join(process.cwd(), "public", …)`
  // في src/lib/storage/productImages.ts — فكانت تُضيف 47 MB لكل دالة منها
  // بلا أي استعمال. استبعادها يُعيد تلك الدوال إلى حجمها قبل التحسين بالضبط.
  outputFileTracingExcludes: {
    "/*": ["public/_opt/**"],
  },

  // أول دخول للإدارة بعد الخمول: شاشة تحميل ثابتة من CDN بدل شاشة بيضاء —
  // راجع src/lib/auth/adminResumeRewrites.ts. لا أثر لها على صفحات الزبناء.
  async rewrites() {
    return {
      beforeFiles: adminResumeRewrites(process.env.NEXT_PUBLIC_SUPABASE_URL),
      afterFiles: [],
      fallback: [],
    };
  },

  // ملفات public/ تُقدَّم افتراضياً بـ"max-age=0, must-revalidate": كل صورة
  // تكلّف رحلة تحقّق كاملة في كل زيارة حتى لو لم تتغيّر، وعلى شبكة ضعيفة
  // ذهاب وإياب لكل صورة أغلى من الصورة نفسها أحياناً.
  //
  // أسبوع واحد لا "immutable": أسماء هذه الملفات ثابتة (SKU/التصنيف)، فلو
  // بدّلت صورة منتج بنفس الاسم يجب أن يراها الزبون قريباً لا بعد سنة.
  // stale-while-revalidate يعطي الشهر التالي عرضاً فورياً من الذاكرة مع
  // تحديث صامت في الخلفية.
  async headers() {
    return [
      {
        // نسخ WebP: `immutable` لسنة. آمنة لأن اسم كل نسخة **بصمة محتوى**
        // أصلها (variants.ts): صورة تتغيّر = رابط جديد، فلا يمكن لمتصفح أن
        // يحتفظ بنسخة قديمة. بلا هذه القاعدة كانت تُقدَّم بـ`max-age=0`
        // (قِيس على المعاينة)، أي رحلة تحقّق لكل صورة في كل زيارة.
        source: "/_opt/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/:dir(product-images|product-images-v2|product-images-v3|categories|brand)/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800, stale-while-revalidate=2592000",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
