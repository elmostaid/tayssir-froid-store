import Link from "@/components/Link";
import {
  getCategoryCoverImages,
  getFeaturedProducts,
  getFilteredCategories,
  getProductCountsByCategory,
  getProductIdsWithVariants,
  getProducts,
  getProductsBySkus,
} from "@/lib/queries/catalog";
import { getSettings, getFeaturedDisplayImages, FALLBACK_SETTINGS } from "@/lib/queries/settings";
import { ProductCard } from "@/components/ProductCard";
import { OtherCategories } from "@/components/OtherCategories";
import { ProductImage } from "@/components/ProductImage";
import { CategoryIcon } from "@/components/CategoryIcon";
import { HowToOrder } from "@/components/HowToOrder";
import { LoadMoreProducts } from "@/components/LoadMoreProducts";
import { getCategoryImage } from "@/lib/categoryImages";
import { DELIVERY_AVAILABILITY } from "@/lib/delivery";
import { resolveProductImageUrls } from "@/lib/storage/resolveProductImageUrl";
import { TOP_DEMAND_SKUS } from "@/lib/catalog/topDemand";
import { WhatsAppInquiryLink } from "@/components/WhatsAppInquiryLink";
import { safeQuery } from "@/lib/safeQuery";

// تُعرض هذه الصفحة ديناميكياً عند كل طلب (وليس عند البناء) لأن بيانات
// المنتجات والأسعار تأتي من قاعدة البيانات ويجب أن تكون محدَّثة دائماً.
export const dynamic = "force-dynamic";

// أربع جمل قصيرة، كل واحدة سطر واحد على الهاتف.
//
// أول نقطة هي الجديدة، وهي سبب هذا التعديل كلّه: المتجر كان يقدّم نفسه
// بـ«البيع بالجملة فقط»، وهو وصفٌ **تكذّبه بياناتنا**. من 419 منتجاً
// نشطاً، **240 كميته الدنيا قطعة واحدة** (57%)، و179 فقط تحتاج أكثر
// (من 2 إلى 20). فالزائر الذي يحتاج قطعة واحدة كان يقرأ أنه ليس زبوناً
// لنا، ويغادر قبل أن يرى ثمناً.
//
// ولا واحدة من الأربع تَعِد بما لا نفي به: لا «أي كمية»، ولا «بلا حد
// أدنى» — الكمية الدنيا لكل منتج ما زالت قائمة وتظهر في مكانها، ويقولها
// سطرٌ مستقلّ تحت هذه النقاط (MIN_QTY_NOTE).
export function buildTrustPoints(): string[] {
  return [
    "البيع بالقطعة والجملة حسب المنتوج",
    "أثمنة مناسبة للتجار والحرفيين",
    // «بعد معاينة السلعة» أكّده صاحب المتجر: شركات التوصيل التي نعمل
    // معها تسمح للزبون بمعاينة القطعة قبل الأداء. وهو أقوى ما في هذه
    // القائمة لزبونٍ يشتري قطعة غيار لا يراها قبل وصولها، فيبقى.
    "الدفع عند الاستلام بعد معاينة السلعة",
    // توفّرٌ لا ثمن: الهيرو يقول أين نصل، لا بكم. والنصّ يأتي من
    // lib/delivery.ts لا مكتوباً هنا، فسياسة التوصيل تبقى مصدراً واحداً.
    `🚚 ${DELIVERY_AVAILABILITY}`,
  ];
}

/**
 * الشرط الوحيد الذي يستحقّ مكاناً في الهيرو.
 *
 * كان شرح الكمية الدنيا هنا سابقاً **ذيلاً ملحقاً بأول نقطة**، فيُطيلها
 * حتى تلتفّ سطرين على الهاتف — ولذلك حُذف. وعودته الآن ليست تراجعاً عن
 * ذلك القرار: السبب الذي أوجبها تغيّر. فحين يقول الهيرو «بالقطعة
 * والجملة»، يصير السكوت عن الكمية الدنيا وعداً ضمنياً بأن كل شيء يُباع
 * بالقطعة — وهو غير صحيح لـ179 منتجاً. والشكل تغيّر أيضاً: سطرٌ مستقلّ
 * صغير، لا ذيلٌ يكسر نقطةً قصيرة.
 *
 * والمعلومة مُتحقَّق منها لا مُفترضة: الكمية الدنيا تختلف فعلاً
 * (1 لـ240 منتجاً، و2–20 لـ179)، وتُعرَض فعلاً في صفحة كل منتج
 * («الكمية الدنيا للطلب» ضمن بطاقة التفاصيل).
 */
export const MIN_QTY_NOTE =
  "الكمية الدنيا للشراء كتختلف حسب المنتوج، وكتبان فصفحة كل منتوج.";

// حجم الدفعة الواحدة في شبكة "جميع المنتجات" بالصفحة الرئيسية.
export const HOME_PAGE_SIZE = 16;

// ترتيب ثابت مطلوب لقسم التصنيفات فالصفحة الرئيسية: الثلاجات، ثم المكيفات
// سبليت، ثم الغسالات العادية. أي تصنيف آخر (لو ظهر مستقبلاً) يبقى بعدها
// بنفس ترتيبه الأصلي من getFilteredCategories.
const HOME_CATEGORY_ORDER = [
  "refrigerator-spare-parts",
  "split-ac-parts",
  "standard-washing-machine-parts",
];

function sortHomeCategories<T extends { slug: string }>(categories: T[]): T[] {
  return categories.slice().sort((a, b) => {
    const indexA = HOME_CATEGORY_ORDER.indexOf(a.slug);
    const indexB = HOME_CATEGORY_ORDER.indexOf(b.slug);
    const rankA = indexA === -1 ? HOME_CATEGORY_ORDER.length : indexA;
    const rankB = indexB === -1 ? HOME_CATEGORY_ORDER.length : indexB;
    return rankA - rankB;
  });
}

export default async function HomePage() {
  const [
    categoriesRaw,
    productCounts,
    categoryCovers,
    products,
    featured,
    featuredDisplayImages,
    measuredTopDemand,
    variantProductIds,
    settings,
  ] = await Promise.all([
    getFilteredCategories("home.getCategories"),
    safeQuery(() => getProductCountsByCategory(), {}, "home.getProductCountsByCategory"),
    // غلاف لكل تصنيف بلا صورة مصمَّمة — من أول منتج فيه بترتيب المدير.
    safeQuery(() => getCategoryCoverImages(), {}, "home.getCategoryCoverImages"),
    // نطلب عنصراً زائداً واحداً لنعرف هل توجد دفعة تالية، بدل استعلام عدّ
    // منفصل. الزائد يُقتطع قبل العرض.
    safeQuery(() => getProducts({ limit: HOME_PAGE_SIZE + 1 }), [], "home.getProducts"),
    // «الأكثر طلباً» — اختيار صاحب المتجر أولاً، والقياس احتياطاً.
    safeQuery(() => getFeaturedProducts(), [], "home.getFeaturedProducts"),
    // صور العرض الخاصة بـ«الأكثر طلباً» — عطلها يُرجع صور المنتجات، لا صفحة ساقطة.
    safeQuery(() => getFeaturedDisplayImages(), {}, "home.getFeaturedDisplayImages"),
    safeQuery(() => getProductsBySkus([...TOP_DEMAND_SKUS]), [], "home.getTopDemand"),
    safeQuery(() => getProductIdsWithVariants(), new Set<number>(), "home.getProductIdsWithVariants"),
    safeQuery(() => getSettings(), FALLBACK_SETTINGS, "home.getSettings"),
  ]);

  const categories = sortHomeCategories(categoriesRaw);

  // الاختيار اليدوي من /admin/featured يفوز كاملاً حين يوجد؛ القائمة
  // المقاسة (topDemand.ts) احتياط لا شريك — لا خلط بين المصدرين، وإلا لم
  // يعد المدير يعرف لماذا ظهر منتج لم يخترْه.
  const topDemand = featured.length > 0 ? featured : measuredTopDemand;

  // مسارات التخزين تُحلّ إلى روابط عرض دفعة واحدة (نفس ما تفعله ProductCard
  // لكل بطاقة على حدة) — التصنيفات ذات الصورة المصمَّمة لا تحتاج شيئاً.
  const coverUrlByPath = await resolveProductImageUrls(
    categories
      .filter((category) => !getCategoryImage(category.slug))
      .map((category) => categoryCovers[category.slug])
      .filter((path): path is string => Boolean(path))
  );

  // الصفحة الرئيسية تعرض الآن كل التصنيفات معاً (للزبون الذي يفضّل التصفّح
  // بلا دخول لتصنيف)، لكن على دفعات: أول HOME_PAGE_SIZE منتجاً فقط تُصيَّر مع
  // الصفحة، والباقي عند الطلب. تحميل الكتالوج كله دفعة واحدة كان سيُثقل
  // الصفحة على الهاتف ويكبّر HTML بلا داعٍ.
  const hasMoreProducts = products.length > HOME_PAGE_SIZE;
  const firstPage = hasMoreProducts ? products.slice(0, HOME_PAGE_SIZE) : products;

  // رسالة استفسار خالصة. كانت «أريد الاطلاع على منتجاتكم **بالجملة**» —
  // وهي تُناقض ما صارت الصفحة تقوله، وتضع في فم زائرٍ يبحث عن قطعة واحدة
  // كلمةً لا تعنيه. الرقم نفسه لم يتغيّر (من الإعدادات كما كان).
  const inquiryMessage = "مرحباً، عندي استفسار بخصوص منتجاتكم.";
  const trustPoints = buildTrustPoints();

  return (
    <div className="mx-auto max-w-6xl px-4 pt-4 pb-5 sm:py-6">
      {/* الحشو والمسافات مُصغَّرة على الهاتف وحده (القيم الأصلية محفوظة خلف
          sm:)، لأن كل بكسل هنا يؤخّر أول منتج بثمنه عن عين الزائر — وهو ما
          يقيسه ارتداد الصفحة الرئيسية. لا لون تغيّر ولا زر ولا بنية: نفس
          البطاقة ونفس الأزرار، أقصر بنحو 80 بكسل على شاشة هاتف. */}
      <section className="rounded-2xl bg-brand-turquoise-tint px-4 py-4 sm:px-5 sm:py-8">
        <span className="inline-block rounded-full bg-brand-orange px-3 py-1 text-xs font-semibold text-white">
          للتجار والحرفيين
        </span>
        {/* حجم العنوان كما هو (24px على الهاتف): التقصير جاء من المسافات
            لا من الخطّ، فلا يصير النصّ أصعب قراءةً مما كان.
            و«بالجملة» خرجت من العنوان لأنها كانت تصف المتجر وصفاً أضيق
            مما هو: 57% من منتجاته تُباع بالقطعة الواحدة. */}
        <h1 className="mt-2 text-2xl font-bold text-neutral-900 sm:mt-3 sm:text-3xl">
          قطع غيار الأجهزة المنزلية
        </h1>

        <ul className="mt-2.5 flex flex-col gap-1 text-sm text-neutral-700 sm:mt-4 sm:gap-1.5 sm:text-base">
          {trustPoints.map((point) => (
            <li key={point} className="flex items-center gap-2">
              <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-brand-turquoise" />
              {point}
            </li>
          ))}
        </ul>

        {/* سطرٌ واحد صغير، لا ذيلٌ على نقطة — انظر MIN_QTY_NOTE أعلاه. */}
        <p className="mt-1.5 text-xs leading-snug text-neutral-600 sm:mt-2.5 sm:text-sm sm:leading-relaxed">
          {MIN_QTY_NOTE}
        </p>

        <div className="mt-3 flex flex-col gap-2 sm:mt-5 sm:flex-row sm:gap-2.5">
          <Link
            href="#categories"
            className="flex min-h-11 items-center justify-center rounded-full bg-brand-orange px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-orange-dark"
          >
            تصفح المنتجات
          </Link>
          {/*
            ثانويّ بوضوح: إطار أخضر على خلفية بيضاء، لا أخضر مملوء. كان
            مملوءاً ومكتوباً فيه «**طلب** عبر واتساب»، فيقرأه الزائر كأنه
            طريق الشراء — وهو يفتح محادثة عامة بلا سلة ولا بيانات زبون.
            نفس القاعدة المطبَّقة في الترويسة: البرتقالي للشراء، والأخضر
            الخفيف للسؤال.
          */}
          <WhatsAppInquiryLink
            whatsappNumber={settings.whatsappNumber}
            message={inquiryMessage}
            kind="general"
            className="flex min-h-11 items-center justify-center gap-2 rounded-full border border-whatsapp bg-white px-5 py-2.5 text-sm font-semibold text-whatsapp-dark transition-colors hover:bg-whatsapp hover:text-white"
          >
            استفسار عبر واتساب
          </WhatsAppInquiryLink>
        </div>
      </section>

      {/* الأكثر طلباً — أول ما يراه الزائر بعد الهيرو مباشرة.
          *
          السبب بالأرقام: 1,557 من 2,068 زائراً هبطوا على هذه الصفحة (75.3%)
          غادروا بلا أي تفاعل — لا فتح منتج ولا إضافة للسلة. والصفحة كانت
          تضع 13 بطاقة تصنيف بنسبة 4:5 وعرض الشاشة كاملاً قبل أول منتج، أي
          نحو تسع شاشات هاتف من التمرير قبل أن يرى الزائر سلعة واحدة بثمنها.
          الزائر الآتي من ريل عن غاز الثلاجات كان يرى نصاً ووعوداً، ولا يرى
          غازاً. */}
      {topDemand.length > 0 && (
        <section className="mt-6">
          <h2 className="border-r-4 border-brand-orange pr-3 text-lg font-bold text-neutral-800">
            الأكثر طلباً
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {topDemand.map((product, index) => (
              <ProductCard
                key={product.id}
                product={product}
                imageUrl={product.primary_image_path}
                // فقط حين القائمة يدوية: القائمة المقاسة الاحتياطية لا صور عرض لها.
                displayImageUrl={featured.length > 0 ? featuredDisplayImages[String(product.id)]?.path ?? null : null}
                hasVariants={variantProductIds.has(product.id)}
                whatsappNumber={settings.whatsappNumber}
                // أول صفّ فقط: هو ما يقع فوق الطيّة على الهاتف.
                priority={index < 2}
              />
            ))}
          </div>
        </section>
      )}

      {/* شرح طريقة الطلب. مكوّن خادم بلا JavaScript ولا صور، فلا أثر له على
          زمن التحميل. */}
      <HowToOrder />

      {categories.length > 0 && (
        <section id="categories" className="mt-8 scroll-mt-20 md:scroll-mt-44">
          <h2 className="border-r-4 border-brand-turquoise pr-3 text-lg font-bold text-neutral-800">
            التصنيفات
          </h2>
          {/* عمودان بدل بطاقة واحدة بعرض الشاشة لكل تصنيف: الثلاثة عشر
              تصنيفاً كانت تُنتج نحو 6,240 بكسل من الصور على هاتف بعرض 384،
              أي تمريراً خالصاً يفصل الزائر عن المنتجات. عمودان يُنزلانها إلى
              نحو 1,800 — ولا ننزل إلى ثلاثة أعمدة لأن اسم التصنيف مطبوع
              داخل الصورة نفسها، وعرض 118 بكسل يجعله غير مقروء. */}
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {categories.map((category) => {
              const count = productCounts[category.id] ?? 0;
              // صورة مصمَّمة للتصنيف إن وُجدت، وإلا غلاف من منتجاته هو.
              // الفرق ليس شكلياً: الصور المصمَّمة تحمل اسم التصنيف مطبوعاً
              // داخلها، وصور المنتجات لا — فهذه وحدها تحتاج الاسم نصاً.
              const brandedSrc = getCategoryImage(category.slug);
              const coverPath = brandedSrc ? null : categoryCovers[category.slug];
              const coverSrc = coverPath ? coverUrlByPath[coverPath] ?? null : null;
              const imageSrc = brandedSrc ?? coverSrc;
              return (
                <Link
                  key={category.id}
                  href={`/category/${category.slug}`}
                  className="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white transition-colors hover:border-brand-turquoise"
                >
                  <span className="relative block aspect-[4/5] w-full bg-neutral-50">
                    {imageSrc ? (
                      // الصورة نفسها تحتوي على اسم التصنيف مطبوعاً فأسفلها
                      // (مصمَّمة هكذا مسبقاً) — لا نكرّر الاسم فنص HTML فوقها
                      // تفادياً للتكرار البصري، ونكتفي بعدد المنتجات تحتها.
                      <ProductImage
                        // مفتاح المانيفست: مسار الصورة المصمَّمة بلا الشرطة
                        // الأولى (كما يقرأها المولِّد من public/)، أو مسار
                        // صورة المنتج حين يكون الغلاف من منتجات التصنيف.
                        storagePath={brandedSrc ? brandedSrc.replace(/^\//, "") : coverPath!}
                        resolvedSrc={imageSrc}
                        alt={category.name_ar}
                        sizes="(max-width: 640px) 50vw, (max-width: 1152px) 33vw, 280px"
                        className="absolute inset-0 h-full w-full object-contain object-center p-2"
                        // التصنيفات نزلت تحت قسم «الأكثر طلباً»، فلا تظهر
                        // منها بطاقة فوق الطيّة أصلاً. حجزها بـpriority كان
                        // سيُنزِّل ثلاث عشرة صورة بأولوية قصوى قبل JavaScript
                        // نفسه — وهو ما كان يؤخّر أول عرض وأول حدث Meta على
                        // الشبكات الضعيفة. (الكسل افتراضي فـProductImage.)
                      />
                    ) : (
                      <span className="flex h-full w-full flex-col items-center justify-center gap-2 p-4">
                        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brand-turquoise-tint text-brand-turquoise-dark">
                          <CategoryIcon slug={category.slug} name={category.name_ar} className="h-7 w-7" />
                        </span>
                        <span className="line-clamp-2 text-center text-sm font-semibold text-neutral-800">
                          {category.name_ar}
                        </span>
                      </span>
                    )}
                  </span>
                  {coverSrc && (
                    <span className="line-clamp-2 px-2 pt-2 text-center text-sm font-semibold text-neutral-800">
                      {category.name_ar}
                    </span>
                  )}
                  <span className="px-3 py-2 text-center text-xs text-neutral-500">
                    {count} {count === 1 ? "منتج" : "منتجات"}
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section className="mt-8">
        <h2 className="border-r-4 border-brand-turquoise pr-3 text-lg font-bold text-neutral-800">
          جميع المنتجات
        </h2>
        {firstPage.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-500">
            لا توجد منتجات منشورة بعد.
          </p>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {firstPage.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  imageUrl={product.primary_image_path}
                  hasVariants={variantProductIds.has(product.id)}
                  whatsappNumber={settings.whatsappNumber}
                />
              ))}
            </div>
            <LoadMoreProducts
              initialOffset={firstPage.length}
              pageSize={HOME_PAGE_SIZE}
              initialHasMore={hasMoreProducts}
            />
          </>
        )}
      </section>

      <OtherCategories allHref="#categories" />
    </div>
  );
}
