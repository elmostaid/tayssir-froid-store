import "server-only";
import { sql } from "@/lib/db";
import type { ImportedItemDraft, ImportedOrderDraft, ImportIssue } from "@/lib/orders/importOrder";
import { isManualOrderSource } from "@/lib/orders/orderSource";

/**
 * «أعد الطلبية»: مسودّة طلبية يدوية من طلبية سابقة — **بلا إنشاء أي طلب
 * وبلا لمس المخزون.** نفس شكل مسودّة البون وطلب واتساب (ImportedOrderDraft)،
 * فيعرضها ManualOrderForm بنفس المحرّر، والمدير يعدّل المنتجات والكميات ثم
 * يؤكّد. الحفظ بعد ذلك يمرّ من createManualOrder نفسه (التحقق من الأثمنة
 * والمخزون والكميات ومفتاح منع التكرار) — لا مسار ثانٍ لإنشاء الطلبيات.
 *
 * الأثمنة **الحالية** لا القديمة، وتكلفة الشراء الحالية. كل فرق يُعرض
 * تنبيهاً: ثمن تغيّر، منتج متوقف أو محذوف، مخزون مسجّل أقل من الكمية،
 * كمية لا توافق قاعدة الحد الأدنى/المضاعفات الحالية. لا شيء يُصحَّح بصمت.
 */

export type ReorderDraft = {
  orderId: number;
  orderNumber: string;
  draft: ImportedOrderDraft;
  warnings: ImportIssue[];
};

const fmt = (n: number) => new Intl.NumberFormat("ar-MA", { maximumFractionDigits: 2 }).format(n);

export async function draftFromPreviousOrder(orderId: number): Promise<ReorderDraft | null> {
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  const [order] = await sql<
    {
      id: string;
      order_number: string;
      customer_name: string;
      customer_phone: string;
      customer_city: string | null;
      customer_address: string | null;
      source: string;
      delivery_fee: string | null;
    }[]
  >`
    select id, order_number, customer_name, customer_phone, customer_city, customer_address, source::text as source, delivery_fee
    from public.orders where id = ${orderId}
  `;
  if (!order) return null;

  const lines = await sql<
    {
      product_id: string | null;
      variant_id: string | null;
      name_snapshot: string;
      sku_snapshot: string | null;
      quantity: number;
      unit_price_snapshot: string;
      sku: string | null;
      name_ar: string | null;
      status: string | null;
      sale_price: string | null;
      purchase_price: string | null;
      stock_quantity: number | null;
      min_order_qty: number | null;
      qty_increment: number | null;
    }[]
  >`
    select oi.product_id, oi.variant_id, oi.product_name_snapshot as name_snapshot, oi.sku_snapshot,
      oi.quantity, oi.unit_price_snapshot,
      p.sku, p.name_ar, p.status::text as status, p.sale_price, p.purchase_price, p.stock_quantity,
      p.min_order_qty, p.qty_increment
    from public.order_items oi
    left join public.products p on p.id = oi.product_id
    where oi.order_id = ${orderId}
    order by oi.id
  `;

  const warnings: ImportIssue[] = [];
  const items: ImportedItemDraft[] = [];
  for (const l of lines) {
    const label = l.name_ar ?? l.name_snapshot;
    if (l.product_id === null || l.status === null) {
      warnings.push({ field: "items", message: `«${l.name_snapshot}» لم يعد في الكتالوج — لم يُضَف.` });
      continue;
    }
    if (l.variant_id !== null) {
      warnings.push({ field: "items", message: `«${label}» كان بنوع (متغير) — أضفه يدوياً بالنوع المناسب.` });
      continue;
    }
    if (l.status !== "published") {
      warnings.push({
        field: "items",
        message: `«${label}» ${l.status === "out_of_stock" ? "غير متوفر حالياً" : "غير منشور حالياً"} — لم يُضَف.`,
      });
      continue;
    }
    const price = Number(l.sale_price);
    const oldPrice = Number(l.unit_price_snapshot);
    if (Math.abs(price - oldPrice) >= 0.005) {
      warnings.push({ field: "items", message: `«${label}»: الثمن تغيّر من ${fmt(oldPrice)} إلى ${fmt(price)} درهم (المسودة بالثمن الحالي).` });
    }
    const stock = l.stock_quantity ?? 0;
    if (stock < l.quantity) {
      warnings.push({ field: "items", message: `«${label}»: المخزون المسجّل ${stock} أقل من الكمية السابقة ${l.quantity}.` });
    }
    const min = l.min_order_qty ?? 1;
    const inc = l.qty_increment ?? 1;
    if (l.quantity < min || (l.quantity - min) % inc !== 0) {
      warnings.push({ field: "items", message: `«${label}»: الكمية ${l.quantity} لا توافق القاعدة الحالية (الحد الأدنى ${min}، بمضاعفات ${inc}).` });
    }
    items.push({
      sku: l.sku ?? l.sku_snapshot ?? "",
      productId: Number(l.product_id),
      name: label,
      quantity: l.quantity,
      unitPrice: price,
      purchasePrice: l.purchase_price !== null ? Number(l.purchase_price) : null,
      stockQuantity: stock,
      priceFromCatalog: true,
    });
  }
  if (items.length === 0) warnings.push({ field: "items", message: "لا منتج من الطلبية السابقة قابل للإضافة الآن." });
  warnings.push({ field: "deliveryFee", message: "رسوم التوصيل منقولة من الطلبية السابقة — راجعها." });

  return {
    orderId: Number(order.id),
    orderNumber: order.order_number,
    warnings,
    draft: {
      customerName: order.customer_name ?? "",
      phone: order.customer_phone ?? "",
      city: order.customer_city ?? "",
      address: order.customer_address ?? "",
      notes: `إعادة طلبية ${order.order_number}`,
      source: isManualOrderSource(order.source) ? order.source : "whatsapp",
      deliveryFee: Number(order.delivery_fee ?? 0),
      actualDeliveryCost: null,
      items,
    },
  };
}
