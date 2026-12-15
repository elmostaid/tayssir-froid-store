import { sql } from "@/lib/db";
import { isValidQuantity } from "@/lib/cart/cartMath";
import type { OrderLine, RejectedLine } from "@/lib/orders/orderLines";
import type { CreateOrderFieldError } from "@/lib/orders/types";
import type { CatalogProduct, CatalogProductVariant } from "@/lib/types";

/**
 * تحويل طلبات السطور إلى سطور جاهزة للكتابة: أسعار وأسماء وتكاليف، كلها
 * **من قاعدة البيانات** لا من المتصفح.
 *
 * وحدة واحدة يستعملها ثلاثة مسارات (طلب الموقع، الطلب اليدوي، تعديل طلب
 * قائم) بدل ثلاث نسخ تنحرف مع الوقت. ما يختلف بينها قواعدُ لا منطق، فمُرِّرت
 * كخيارات صريحة يُقرأ من اسمها ماذا يتساهل كل مسار ولماذا.
 */

export type LineRequest = {
  productId: number;
  variantId: number | null;
  quantity: number;
  /** ثمن بيع خاص لهذا الطلب. يُتجاهَل ما لم يُسمح به صراحةً. */
  unitPriceOverride?: number | null;
};

export type ResolveLinesOptions = {
  /**
   * طلبات واتساب والهاتف تُبرَم بالكلام: "خذها بـ280 بدل 320". السماح
   * بالثمن الخاص هنا هو الفرق بين تسجيل البيع كما وقع فعلاً وبين تزوير
   * الأرقام لتوافق قائمة الأسعار.
   */
  allowPriceOverride: boolean;
  /**
   * الكمية الدنيا ومضاعفاتها قاعدة **بيع بالجملة على الموقع**، لا قانون
   * طبيعة. المدير الذي باع قطعة واحدة في المحل يسجّل الواقع.
   */
  enforceQuantityRules: boolean;
  /**
   * حالة "غير متوفر" تُخفي المنتج عن زبائن الموقع؛ لا معنى لها حين يكون
   * البيع قد **وقع فعلاً**. المخزون نفسه يبقى محمياً على أي حال بالحجز
   * الذرّي في orderLines.reserveStock — فلا يصير سالباً أبداً.
   */
  enforceAvailability: boolean;
  /**
   * بدل إسقاط الطلب كلِّه عند أوّل سطر مرفوض، نُرجع السطر بحالته وسببه
   * فيُحفظ داخل الطلب. طلب الموقع وحده يحتاج هذا: الزبون يكون قد غادر إلى
   * واتساب، فرفضٌ صامت يعني ضياع الطلبية كلها — وهو ما وقع فعلاً على سلة
   * من 154 منتجاً بسبب منتج واحد نفد.
   */
  rejectLinesInsteadOfFailing?: boolean;
  /**
   * المنتج «المسودة» (غير المنشور) مخفي عن الموقع، لكنه سلعة حقيقية في
   * المحل: البيع اليدوي من لوحة الإدارة يقبله، بشرط المخزون (الحجز الذرّي
   * نفسه). المؤرشف والمنتج في تصنيف معطَّل يبقيان مرفوضين. الموقع وواتساب
   * يقرآن العرض العام كما كانا، فلا يظهر للزبائن أبداً.
   */
  includeUnpublished?: boolean;
};

export const WEBSITE_LINE_RULES: ResolveLinesOptions = {
  allowPriceOverride: false,
  enforceQuantityRules: true,
  enforceAvailability: true,
  rejectLinesInsteadOfFailing: true,
};

export const MANUAL_LINE_RULES: ResolveLinesOptions = {
  allowPriceOverride: true,
  enforceQuantityRules: false,
  enforceAvailability: false,
  includeUnpublished: true,
};

/**
 * سلة "أكمل الطلب عبر واتساب" — لقطة إعلامية لا طلب مُلزِم بعد. لا فرض
 * توفّر ولا قواعد كمية (الزبون قد يعدّل كل شيء في محادثة واتساب لاحقاً)،
 * ولا ثمن خاص (لم يُتَّفق على شيء بعد). enforceAvailability/enforceQuantityRules
 * بقيمة false تعني أصلاً أن reject() لن يُستدعى أبداً هنا (انظر الشرطين
 * أسفله) — كل سطر يصل بسعره واسمه الحاليين من القاعدة دائماً.
 */
export const WHATSAPP_LEAD_LINE_RULES: ResolveLinesOptions = {
  allowPriceOverride: false,
  enforceQuantityRules: false,
  enforceAvailability: false,
  rejectLinesInsteadOfFailing: true,
};

/** ما يحتاجه التحويل من المنتج؛ الحالة قد تكون «مسودة» في البيع اليدوي. */
type ResolvedProduct = Pick<
  CatalogProduct,
  "id" | "sku" | "name_ar" | "sale_price" | "min_order_qty" | "qty_increment" | "stock_quantity"
> & { status: CatalogProduct["status"] | "draft" };

export type ResolvedLines = {
  lines: OrderLine[];
  errors: CreateOrderFieldError[];
  /** سطور اختارها الزبون ورُفضت، تُحفظ في الطلب بحالتها بدل أن تختفي. */
  rejected: RejectedLine[];
};

export async function resolveOrderLines(
  items: LineRequest[],
  options: ResolveLinesOptions
): Promise<ResolvedLines> {
  const productIds = [...new Set(items.map((item) => item.productId))];
  const variantIds = [
    ...new Set(items.map((item) => item.variantId).filter((id): id is number => id !== null)),
  ];

  // نفس الحقول ونفس الحساب في المسارين؛ الفرق الوحيد: البيع اليدوي يضمّ
  // «المسودة» أيضاً (انظر includeUnpublished). المؤرشف والتصنيف المعطَّل لا.
  const products = options.includeUnpublished
    ? await sql<ResolvedProduct[]>`
        select p.id, p.sku, p.name_ar, p.sale_price, p.min_order_qty, p.qty_increment,
               p.stock_quantity, p.status
        from public.products p
        join public.categories c on c.id = p.category_id
        where p.id = any(${productIds})
          and p.status in ('published', 'out_of_stock', 'draft')
          and c.is_active = true
      `
    : await sql<ResolvedProduct[]>`
        select * from public.catalog_products where id = any(${productIds})
      `;
  const variants =
    variantIds.length === 0
      ? []
      : options.includeUnpublished
        ? await sql<CatalogProductVariant[]>`
            select v.id, v.product_id, v.variant_name,
                   coalesce(v.sale_price_override, p.sale_price) as sale_price,
                   v.stock_quantity,
                   coalesce(v.min_order_qty_override, p.min_order_qty) as min_order_qty,
                   coalesce(v.qty_increment_override, p.qty_increment) as qty_increment,
                   v.sort_order
            from public.product_variants v
            join public.products p on p.id = v.product_id
            where v.id = any(${variantIds}) and v.is_active = true
              and p.status in ('published', 'out_of_stock', 'draft')
          `
        : await sql<CatalogProductVariant[]>`
            select * from public.catalog_product_variants where id = any(${variantIds})
          `;

  const purchasePriceRows = await sql<{ id: number; purchase_price: string | null }[]>`
    select id, purchase_price from public.products where id = any(${productIds})
  `;
  const variantPurchasePriceRows =
    variantIds.length > 0
      ? await sql<{ id: number; purchase_price_override: string | null }[]>`
          select id, purchase_price_override from public.product_variants where id = any(${variantIds})
        `
      : [];

  const productById = new Map(products.map((p) => [p.id, p]));
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const purchasePriceById = new Map(purchasePriceRows.map((p) => [p.id, p.purchase_price]));
  const variantPurchasePriceById = new Map(
    variantPurchasePriceRows.map((v) => [v.id, v.purchase_price_override])
  );

  const lines: OrderLine[] = [];
  const errors: CreateOrderFieldError[] = [];
  const rejected: RejectedLine[] = [];

  /** سطر مرفوض لكنّ بياناته معروفة — يُحفظ في الطلب أو يُرفع كخطأ حسب الوضع. */
  const reject = (
    product: ResolvedProduct,
    variantName: string | null,
    price: number,
    quantity: number,
    variantId: number | null,
    status: "out_of_stock" | "invalid",
    reason: string,
    fieldKey: string
  ) => {
    if (!options.rejectLinesInsteadOfFailing) {
      errors.push({ field: fieldKey, message: reason });
      return;
    }
    rejected.push({
      status,
      reason,
      line: {
        productId: product.id,
        variantId,
        nameSnapshot: variantName ? `${product.name_ar} — ${variantName}` : product.name_ar,
        skuSnapshot: product.sku,
        unitPrice: price,
        quantity,
        lineTotal: price * quantity,
        purchasePriceSnapshot: null,
      },
    });
  };

  for (const item of items) {
    const fieldKey = `item:${item.productId}:${item.variantId ?? "base"}`;
    const product = productById.get(item.productId);

    if (!product) {
      errors.push({
        field: fieldKey,
        message: "أحد المنتجات في سلتك لم يعد متوفراً. الرجاء إزالته من السلة.",
      });
      continue;
    }

    let effectivePrice = Number(product.sale_price);
    let effectiveMinQty = product.min_order_qty;
    let effectiveIncrement = product.qty_increment;
    let effectiveStock = product.stock_quantity;
    let variantName: string | null = null;

    if (item.variantId !== null) {
      const variant = variantById.get(item.variantId);
      if (!variant || variant.product_id !== item.productId) {
        errors.push({
          field: fieldKey,
          message: `النوع المختار من "${product.name_ar}" لم يعد متوفراً. الرجاء اختيار نوع آخر.`,
        });
        continue;
      }
      effectivePrice = Number(variant.sale_price);
      effectiveMinQty = variant.min_order_qty;
      effectiveIncrement = variant.qty_increment;
      effectiveStock = variant.stock_quantity;
      variantName = variant.variant_name;
    }

    if (options.enforceAvailability) {
      if (product.status === "out_of_stock") {
        reject(product, variantName, effectivePrice, item.quantity, item.variantId,
          "out_of_stock", `"${product.name_ar}" غير متوفر للطلب حالياً.`, fieldKey);
        continue;
      }
      if (effectiveStock <= 0) {
        reject(product, variantName, effectivePrice, item.quantity, item.variantId,
          "out_of_stock", `"${product.name_ar}" نفدت كميته حالياً.`, fieldKey);
        continue;
      }
    }

    if (options.enforceQuantityRules) {
      if (!isValidQuantity(item.quantity, effectiveMinQty, effectiveIncrement)) {
        reject(product, variantName, effectivePrice, item.quantity, item.variantId,
          "invalid",
          `الكمية المطلوبة من "${product.name_ar}" غير صحيحة (الحد الأدنى ${effectiveMinQty}، بمضاعفات ${effectiveIncrement}).`,
          fieldKey);
        continue;
      }
    } else if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      errors.push({
        field: fieldKey,
        message: `الكمية المطلوبة من "${product.name_ar}" يجب أن تكون عدداً صحيحاً أكبر من صفر.`,
      });
      continue;
    }

    if (options.allowPriceOverride && item.unitPriceOverride != null) {
      const override = Number(item.unitPriceOverride);
      if (!Number.isFinite(override) || override < 0) {
        errors.push({
          field: fieldKey,
          message: `ثمن البيع الخاص لـ"${product.name_ar}" غير صالح.`,
        });
        continue;
      }
      effectivePrice = override;
    }

    // ثمن الشراء الفعلي وقت الطلب: أولوية لـvariant.purchase_price_override
    // إن وُجد، وإلا product.purchase_price — يُخزَّن كـsnapshot ثابت فـ
    // order_items ولا يتأثر بأي تعديل لاحق على ثمن الشراء (انظر
    // adminReports.ts للاستهلاك).
    const rawPurchasePrice =
      item.variantId !== null
        ? (variantPurchasePriceById.get(item.variantId) ??
          purchasePriceById.get(item.productId) ??
          null)
        : (purchasePriceById.get(item.productId) ?? null);

    lines.push({
      productId: product.id,
      variantId: item.variantId,
      nameSnapshot: variantName ? `${product.name_ar} — ${variantName}` : product.name_ar,
      skuSnapshot: product.sku,
      unitPrice: effectivePrice,
      quantity: item.quantity,
      lineTotal: effectivePrice * item.quantity,
      purchasePriceSnapshot: rawPurchasePrice === null ? null : Number(rawPurchasePrice),
    });
  }

  return { lines, errors, rejected };
}
