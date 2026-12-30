import type { Metadata } from "next";
import Link from "@/components/Link";
import { notFound } from "next/navigation";
import {
  getProductBySlug,
  getProductImages,
  getProductVariants,
} from "@/lib/queries/catalog";
import { getSettings, FALLBACK_SETTINGS } from "@/lib/queries/settings";
import { resolveImageUrl } from "@/lib/images";
import { resolveProductImageUrl, resolveProductImageUrls } from "@/lib/storage/resolveProductImageUrl";
import { ProductImage } from "@/components/ProductImage";
import { THUMB_WIDTHS } from "@/lib/images/variants";
import { formatMad } from "@/lib/format";
import { productInquiryMessage } from "@/lib/whatsapp";
import { WhatsAppInquiryLink } from "@/components/WhatsAppInquiryLink";
import { DELIVERY_AVAILABILITY, DELIVERY_COST_TIMING } from "@/lib/delivery";
import { safeQuery } from "@/lib/safeQuery";
import { AddToCartForm } from "@/components/AddToCartForm";
import { OtherCategories } from "@/components/OtherCategories";
import { ProductViewContentPixel } from "@/components/ProductViewContentPixel";
import { ProductViewItemGa } from "@/components/ProductViewItemGa";
import { ProductViewAnalytics } from "@/components/ProductViewAnalytics";
import { ServiceUnavailableError } from "@/lib/serviceUnavailable";
import { getSiteUrl } from "@/lib/siteUrl";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ slug: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const product = await safeQuery(
    () => getProductBySlug(slug),
    null,
    "product.generateMetadata"
  );
  if (!product) return {};

  const title = product.meta_title ?? product.name_ar;
  const description = product.meta_description ?? product.description_ar ?? undefined;
  const siteUrl = getSiteUrl();
  const path = `/product/${product.slug}`;
  const imageUrl = product.primary_image_path
    ? await resolveProductImageUrl(product.primary_image_path)
    : undefined;

  return {
    title,
    description,
    alternates: siteUrl ? { canonical: path } : undefined,
    openGraph: {
      title,
      description,
      url: siteUrl ? path : undefined,
      images: imageUrl ? [{ url: imageUrl }] : undefined,
    },
  };
}

export default async function ProductPage({ params }: Props) {
  const { slug } = await params;

  let product: Awaited<ReturnType<typeof getProductBySlug>>;
  try {
    product = await getProductBySlug(slug);
  } catch (error) {
    console.error("ProductPage: تعذّر الاتصال بقاعدة البيانات", error);
    // نرمي بدل العرض المباشر: العرض كان يُرسل HTTP 200 مع صفحة عطل،
    // فيبدو العطل نجاحاً لأي مراقبة ولمحركات البحث. الرمي يُنتج 5xx
    // حقيقياً ويعرض error.tsx بنفس النص المعروض للزبون.
    throw new ServiceUnavailableError("product");
  }

  if (!product) {
    notFound();
  }

  const [images, variants, settings] = await Promise.all([
    safeQuery(() => getProductImages(product.id), [], "product.getProductImages"),
    safeQuery(() => getProductVariants(product.id), [], "product.getProductVariants"),
    safeQuery(() => getSettings(), FALLBACK_SETTINGS, "product.getSettings"),
  ]);

  const mainImage = images[0];
  // نفس الحل المستعمل فـ/admin/products: نحل رابط كل صورة من جهة الخادم
  // (محلي للصور القديمة، أو Supabase Storage الحقيقي للصور المرفوعة حديثاً
  // — بما فيها صورة أصبحت رئيسية للتو من لوحة الإدارة). لا ترمي أي استثناء.
  const imageUrlByPath = await resolveProductImageUrls(images.map((img) => img.storage_path));
  const resolveGalleryUrl = (storagePath: string) => imageUrlByPath[storagePath] ?? resolveImageUrl(storagePath);
  const mainImageUrl = mainImage ? resolveGalleryUrl(mainImage.storage_path) : null;
  const inquiryMessage = productInquiryMessage(product.name_ar, product.sku);
  const isUnavailable = product.status === "out_of_stock" || product.stock_quantity <= 0;
  const statusLabel =
    product.status === "out_of_stock"
      ? "غير متوفر للطلب"
      : product.stock_quantity <= 0
        ? "نفدت الكمية"
        : "متوفر";

  const siteUrl = getSiteUrl();
  // بيانات Product/Offer الحقيقية فقط (السعر والتوفر الفعليان من قاعدة
  // البيانات نفسها) — بدون أي Reviews أو Ratings وهمية.
  const productJsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name_ar,
    sku: product.sku,
    ...(mainImageUrl ? { image: [mainImageUrl] } : {}),
    ...(product.description_ar ? { description: product.description_ar } : {}),
    offers: {
      "@type": "Offer",
      priceCurrency: "MAD",
      price: product.sale_price,
      availability: isUnavailable
        ? "https://schema.org/OutOfStock"
        : "https://schema.org/InStock",
      ...(siteUrl ? { url: `${siteUrl}/product/${product.slug}` } : {}),
    },
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(productJsonLd) }}
      />
      <nav className="text-xs text-neutral-500">
        <Link href="/" className="hover:underline">
          الرئيسية
        </Link>
        {" / "}
        <Link
          href={`/category/${product.category_slug}`}
          className="hover:text-brand-turquoise-dark hover:underline"
        >
          {product.category_name_ar}
        </Link>
      </nav>

      <div className="mt-4 grid gap-6 md:grid-cols-2">
        <div>
          <div className="relative aspect-square w-full overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100">
            {mainImage && mainImageUrl ? (
              <ProductImage
                storagePath={mainImage.storage_path}
                resolvedSrc={mainImageUrl}
                alt={mainImage.alt_text_ar ?? product.name_ar}
                sizes="(max-width: 768px) 100vw, 500px"
                // **بلا نسخة محسَّنة عمداً.** هذه الصورة تُعرض بعرض الشاشة
                // كاملاً (1170 بكسلاً على كثافة 3×)، والقياس أثبت أن
                // WebP@1080 لأصولنا (1200×1600 أصلاً) **أكبر من الأصل
                // بـ11%**. فنسخة 540 كانت ستُكبَّر وتبدو ناعمة لصنايعي
                // يفحص القطعة، ونسخة 1080 كانت ستُثقل الصفحة. الأصل هو
                // الخيار الصحيح هنا — بلا تغيير عمّا يراه الزبون اليوم.
                widths={null}
                priority
                className="absolute inset-0 h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-sm text-neutral-400">
                بدون صورة
              </div>
            )}
          </div>
          {images.length > 1 && (
            <div className="mt-3 grid grid-cols-4 gap-2">
              {images.slice(1).map((image) => (
                <div
                  key={image.id}
                  className="relative aspect-square overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100"
                >
                  <ProductImage
                    storagePath={image.storage_path}
                    resolvedSrc={resolveGalleryUrl(image.storage_path)}
                    alt={image.alt_text_ar ?? product.name_ar}
                    sizes="120px"
                    widths={THUMB_WIDTHS}
                    className="absolute inset-0 h-full w-full object-contain"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <h1 className="text-xl font-bold text-neutral-900">{product.name_ar}</h1>
          <p className="mt-1 text-xs text-neutral-500">
            SKU: {product.sku}
            {product.name_fr && ` — ${product.name_fr}`}
          </p>

          <p className="mt-4 text-2xl font-bold text-brand-orange">
            {formatMad(product.sale_price)}
            <span className="text-sm font-normal text-neutral-500">
              {" "}
              / {product.unit_label}
            </span>
          </p>

          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-lg bg-neutral-100 p-3">
              <dt className="text-neutral-500">الكمية الدنيا للطلب</dt>
              <dd className="font-semibold text-neutral-800">
                {product.min_order_qty} {product.unit_label}
              </dd>
            </div>
            <div className="rounded-lg bg-neutral-100 p-3">
              <dt className="text-neutral-500">درجة الزيادة</dt>
              <dd className="font-semibold text-neutral-800">
                مضاعفات {product.qty_increment}
              </dd>
            </div>
            <div className="rounded-lg bg-neutral-100 p-3">
              <dt className="text-neutral-500">الحالة</dt>
              <dd
                className={`font-semibold ${
                  isUnavailable ? "text-red-700" : "text-brand-turquoise-dark"
                }`}
              >
                {statusLabel}
              </dd>
            </div>
            <div className="rounded-lg bg-neutral-100 p-3">
              <dt className="text-neutral-500">المخزون</dt>
              <dd className="font-semibold text-neutral-800">
                {product.stock_quantity} {product.unit_label}
              </dd>
            </div>
          </dl>

          <ProductViewContentPixel
            sku={product.sku}
            name={product.name_ar}
            price={Number(product.sale_price)}
            category={product.category_name_ar}
          />
          <ProductViewAnalytics productId={product.id} sku={product.sku} />
          <ProductViewItemGa
            sku={product.sku}
            name={product.name_ar}
            price={Number(product.sale_price)}
            category={product.category_name_ar}
          />
          <AddToCartForm
            product={product}
            variants={variants}
            imageUrl={mainImage?.storage_path ?? null}
          />

          {product.description_ar && (
            <div className="mt-4">
              <h2 className="text-sm font-semibold text-neutral-800">الوصف</h2>
              <p className="mt-1 text-sm text-neutral-600 whitespace-pre-line">
                {product.description_ar}
              </p>
            </div>
          )}

          {product.technical_specs && (
            <div className="mt-4">
              <h2 className="text-sm font-semibold text-neutral-800">
                المواصفات التقنية
              </h2>
              <p className="mt-1 text-sm text-neutral-600 whitespace-pre-line">
                {product.technical_specs}
              </p>
            </div>
          )}

          <WhatsAppInquiryLink
            whatsappNumber={settings.whatsappNumber}
            message={inquiryMessage}
            kind="product"
            productSku={product.sku}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-full border border-whatsapp px-5 py-3 text-sm font-semibold text-whatsapp-dark transition-colors hover:bg-whatsapp hover:text-white"
          >
            استفسار عبر واتساب
          </WhatsAppInquiryLink>

          <ul className="mt-4 flex flex-col gap-1.5 rounded-xl bg-neutral-100 p-4 text-xs text-neutral-600">
            <li>البيع بالجملة فقط</li>
            <li>الدفع عند الاستلام بعد معاينة السلعة</li>
            <li>🚚 {DELIVERY_AVAILABILITY}</li>
            <li>{DELIVERY_COST_TIMING}</li>
          </ul>
        </div>
      </div>

      <OtherCategories currentSlugs={[product.category_slug]} />
    </div>
  );
}
