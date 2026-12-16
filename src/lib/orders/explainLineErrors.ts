import { sql } from "@/lib/db";
import { UNAVAILABLE_PRODUCT_MESSAGE } from "@/lib/orders/resolveLines";
import type { CreateOrderFieldError } from "@/lib/orders/types";

/**
 * الطلب اليدوي فقط: حين يُرفض سطر برسالة الكتالوج العامة («أحد المنتجات في
 * سلتك لم يعد متوفراً…»)، تُستبدل برسالة تسمّي المنتج ومرجعه والسبب الدقيق.
 *
 * لا يغيّر أي قاعدة بيع: القرار اتُّخذ قبله في resolveOrderLines بنفس الشروط
 * (منشور أو نفد مخزونه، في قسم مفعّل). هذه الدالة تقرأ فقط، وتُستدعى فقط
 * بعد الرفض، فالحفظ الناجح لا يمرّ منها أبداً. رسالة الموقع للزبون لا تتغيّر.
 */
export async function explainLineErrors(errors: CreateOrderFieldError[]): Promise<CreateOrderFieldError[]> {
  const ids = new Set<number>();
  for (const error of errors) {
    const productId = productIdOf(error);
    if (productId !== null && error.message === UNAVAILABLE_PRODUCT_MESSAGE) ids.add(productId);
  }
  if (ids.size === 0) return errors;

  const rows = await sql<
    { id: number; sku: string; name_ar: string; status: string; category_name: string | null; category_active: boolean | null }[]
  >`
    select p.id, p.sku, p.name_ar, p.status::text as status, c.name_ar as category_name, c.is_active as category_active
    from public.products p
    left join public.categories c on c.id = p.category_id
    where p.id = any(${[...ids]}::bigint[])
  `;
  const byId = new Map(rows.map((row) => [Number(row.id), row]));

  return errors.map((error) => {
    const productId = productIdOf(error);
    if (productId === null || error.message !== UNAVAILABLE_PRODUCT_MESSAGE) return error;
    return { ...error, message: explain(productId, byId.get(productId)) };
  });
}

function productIdOf(error: CreateOrderFieldError): number | null {
  const match = /^item:(\d+):/.exec(error.field);
  return match ? Number(match[1]) : null;
}

function explain(
  productId: number,
  product: { sku: string; name_ar: string; status: string; category_name: string | null; category_active: boolean | null } | undefined,
): string {
  if (!product) return `منتج محذوف من الكتالوج (رقم ${productId}) — احذفه من الطلب.`;
  const label = `«${product.name_ar}» (${product.sku})`;
  if (product.status === "draft") {
    return `${label} غير منشور (مسودة)، فلا يمكن بيعه. انشره من صفحة المنتج أو احذفه من الطلب.`;
  }
  if (product.status === "archived") {
    return `${label} مؤرشف، فلا يمكن بيعه. احذفه من الطلب أو استبدله بمنتج آخر.`;
  }
  if (product.category_active !== true) {
    const category = product.category_name ? ` («${product.category_name}»)` : "";
    return `${label} في قسم غير مفعّل${category}، فلا يمكن بيعه. فعّل القسم أو احذف المنتج من الطلب.`;
  }
  // حالة نادرة: تغيّر المنتج بين الرفض وهذه القراءة.
  return `${label} لم يكن متاحاً للبيع لحظة الحفظ. أعد المحاولة، أو احذفه من الطلب.`;
}
