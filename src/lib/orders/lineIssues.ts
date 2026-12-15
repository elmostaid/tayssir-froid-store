import { sql } from "@/lib/db";
import type { LineRequest } from "@/lib/orders/resolveLines";
import { lineIssuesSummary, type LineIssue } from "@/lib/orders/lineIssueTypes";
import type { CreateOrderFieldError } from "@/lib/orders/types";

export type { LineIssue, LineIssueReason } from "@/lib/orders/lineIssueTypes";

/**
 * لماذا يُرفض سطر في طلب يدوي؟ — تشخيص كامل قبل أي كتابة.
 *
 * ## السبب الحقيقي لرسالة «أحد المنتجات في سلتك لم يعد متوفراً»
 *
 * البحث في النموذج واستيراد البون يقرآن جدول `products` كلّه، بينما الحفظ
 * (resolveOrderLines) يقرأ العرض `catalog_products` الذي لا يضمّ إلا منتجاً
 * «منشوراً» أو «غير متوفر» في تصنيف مفعَّل. فمنتجٌ في حالة «مسودة» يظهر في
 * البحث ويُضاف ويبدو «موجوداً»، ثم يرفضه الحفظ برسالة عامة بلا اسم. وفي
 * الإنتاج 16 منتجاً بهذه الحالة، كلها بمخزون.
 *
 * ## الشرط الواحد (قرار صاحب المشروع)
 *
 * البيع اليدوي من لوحة الإدارة يقبل «المنشور» و«غير المتوفر» و«المسودة»
 * (بشرط المخزون — المسودة لا تُحفظ أبداً «غير متوفر»)، في تصنيف مفعَّل.
 * المؤرشف والمحذوف والتصنيف المعطَّل مرفوضة. المسودة تبقى مخفية عن الموقع.
 * نفس الشرط في البحث (adminProductSearch) والبون (importOrder) والتحقق الحيّ
 * (checkOrderLinesAction) والحفظ (resolveOrderLines + includeUnpublished)،
 * فلا يقبل أحدها ما يرفضه غيره.
 *
 * هذه الوحدة تقول أيّ منتج يمنع الحفظ، ولماذا بالضبط، وكلَّ المنتجات دفعة
 * واحدة — والحجز الذرّي في reserveStock يبقى هو الحارس الفعلي للمخزون.
 */

type ProductRow = {
  id: number;
  sku: string;
  name_ar: string;
  status: string;
  stock_quantity: number;
  category_name: string | null;
  category_active: boolean | null;
  image_path: string | null;
};

type VariantRow = {
  id: number;
  product_id: number;
  variant_name: string;
  stock_quantity: number;
  is_active: boolean;
};

const lineKey = (productId: number, variantId: number | null) => `${productId}:${variantId ?? "base"}`;

/**
 * يشخّص كل السطور دفعة واحدة. قراءة فقط.
 *
 * `checkStock`: الطلب اليدوي الجديد يرفض الحفظ إن لم يكفِ المخزون (الحجز
 * الذرّي يرمي)، فالتشخيص المسبق يعرض كل السطور الناقصة معاً بدل أوّلها.
 * تعديل طلب قائم لا يحتاجه: هناك يُحفظ السطر الناقص بحالة «غير متوفر» —
 * إلا المنتج «المسودة»: لا يُباع يدوياً إلا بمخزون كافٍ، فيُفحص دائماً.
 *
 * `reservedByKey`: كميات يحجزها الطلب أصلاً (تعديل طلب قائم) — تُضاف إلى
 * المتاح.
 */
export async function diagnoseOrderLines(
  items: LineRequest[],
  options: { checkStock: boolean; reservedByKey?: Map<string, number> } = { checkStock: true }
): Promise<LineIssue[]> {
  if (items.length === 0) return [];
  const productIds = [...new Set(items.map((i) => i.productId).filter((id) => Number.isInteger(id) && id > 0))];
  const variantIds = [
    ...new Set(items.map((i) => i.variantId).filter((id): id is number => id !== null)),
  ];

  const products = productIds.length
    ? await sql<ProductRow[]>`
        select p.id, p.sku, p.name_ar, p.status, p.stock_quantity,
               c.name_ar as category_name, c.is_active as category_active,
               (select pi.storage_path from public.product_images pi
                where pi.product_id = p.id
                order by pi.is_primary desc, pi.sort_order asc limit 1) as image_path
        from public.products p
        left join public.categories c on c.id = p.category_id
        where p.id = any(${productIds})
      `
    : [];
  const variants = variantIds.length
    ? await sql<VariantRow[]>`
        select id, product_id, variant_name, stock_quantity, is_active
        from public.product_variants where id = any(${variantIds})
      `
    : [];

  const productById = new Map(products.map((p) => [p.id, p]));
  const variantById = new Map(variants.map((v) => [v.id, v]));

  // نفس المنتج قد يتكرّر في سطرين: المخزون يُقارن بمجموعهما.
  const requestedByKey = new Map<string, number>();
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) continue;
    const key = lineKey(item.productId, item.variantId);
    requestedByKey.set(key, (requestedByKey.get(key) ?? 0) + item.quantity);
  }

  const issues: LineIssue[] = [];
  const reportedStock = new Set<string>();

  for (const item of items) {
    const product = productById.get(item.productId);
    const base = {
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
      available: null as number | null,
    };

    if (!product) {
      issues.push({
        ...base,
        reason: "deleted",
        sku: null,
        name: null,
        imagePath: null,
        message: `منتج بالمعرّف #${item.productId} غير موجود في قاعدة البيانات (محذوف أو معرّف غير صحيح في مسودة قديمة). احذفه من الطلب أو استبدله.`,
      });
      continue;
    }

    const who = `«${product.name_ar}» (${product.sku})`;
    const known = { ...base, sku: product.sku, name: product.name_ar, imagePath: product.image_path };

    // «المسودة» تُقبل في البيع اليدوي (بشرط المخزون، أسفله) ولا تظهر في الموقع.
    // المؤرشف وحده مرفوض.
    if (product.status === "archived") {
      issues.push({
        ...known,
        reason: "archived",
        message: `${who} مؤرشف، فلا يُباع. استبدله أو احذفه من الطلب، أو أرجعه من صفحة المنتج إن كان ذلك خطأ.`,
      });
      continue;
    }
    const isDraft = product.status === "draft";
    if (product.category_active === false || product.category_active === null) {
      issues.push({
        ...known,
        reason: "category_inactive",
        message: `${who} في تصنيف «${product.category_name ?? "غير معروف"}» المعطَّل، فهو مخفي معه. فعّل التصنيف، أو استبدل المنتج، أو احذفه.`,
      });
      continue;
    }

    let stock = product.stock_quantity;
    let label = who;
    if (item.variantId !== null) {
      const variant = variantById.get(item.variantId);
      if (!variant || variant.product_id !== item.productId || !variant.is_active) {
        issues.push({
          ...known,
          reason: "variant_missing",
          message: `النوع المختار من ${who} غير موجود أو معطَّل. اختر نوعاً آخر أو احذف السطر.`,
        });
        continue;
      }
      stock = variant.stock_quantity;
      label = `«${product.name_ar} — ${variant.variant_name}» (${product.sku})`;
    }

    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      issues.push({
        ...known,
        reason: "invalid_quantity",
        message: `الكمية المطلوبة من ${label} يجب أن تكون عدداً صحيحاً أكبر من صفر.`,
      });
      continue;
    }

    if (options.checkStock || isDraft) {
      const key = lineKey(item.productId, item.variantId);
      if (reportedStock.has(key)) continue;
      const requested = requestedByKey.get(key) ?? item.quantity;
      const available = stock + (options.reservedByKey?.get(key) ?? 0);
      if (requested > available) {
        reportedStock.add(key);
        issues.push({
          ...known,
          reason: "insufficient_stock",
          available: Math.max(available, 0),
          message: `المخزون المتوفر من ${label} هو ${Math.max(available, 0)} والمطلوب ${requested}.${
            isDraft ? " المنتج غير منشور على الموقع، ولا يُباع يدوياً إلا بمخزون كافٍ." : ""
          } خفّض الكمية، أو صحّح المخزون، أو استبدل المنتج.`,
        });
      }
    }
  }

  return issues;
}

/** كل سطر مشخَّص خطأٌ مستقل يحمل تشخيصه؛ والأوّل يحمل الملخّص للعرض العام. */
export function issueErrors(issues: LineIssue[]): CreateOrderFieldError[] {
  return issues.map((issue, index) => ({
    field: `item:${issue.productId}:${issue.variantId ?? "base"}`,
    message: index === 0 ? lineIssuesSummary(issues) : issue.message,
    issue,
  }));
}
