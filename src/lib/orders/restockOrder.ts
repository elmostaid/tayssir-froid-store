import type { Sql, TransactionSql } from "postgres";
import { RESTOCKING_STATUSES, type CancellationReason, type OrderStatus } from "@/lib/orders/orderStatus";

type Trx = TransactionSql<Record<string, unknown>> | Sql<Record<string, unknown>>;

const RESTOCK_MOVEMENT_REASON: Record<"cancelled" | "returned", string> = {
  cancelled: "order_cancelled",
  returned: "order_returned",
};

const RESTOCK_DEFAULT_NOTE: Record<"cancelled" | "returned", string> = {
  cancelled: "تم إلغاء الطلب وإرجاع المخزون",
  returned: "تم تسجيل الطلب كراجع وإرجاع المخزون",
};

// إلغاء الطلب أو تسجيله كراجع (returned): نفس المنطق بالضبط لكلتا الحالتين
// — يُرجع المخزون المحجوز عند إنشاء الطلب (سطراً بسطر، مع تسجيل حركة مخزون
// معاكسة لكل سطر). الحماية من استرجاع مزدوج للمخزون تمنع الانتقال بين
// الحالتين المُرجِعتين للمخزون في أي اتجاه (ملغى→راجع أو راجع→ملغى أو نفس
// الحالة مرتين) — فحص الحالة الحالية داخل نفس Transaction (مع قفل الصف عبر
// for update) قبل أي تحديث يمنع أي سباق (race condition) أيضاً.
//
// نُقلت كما هي من actions.ts (2026-12-12) لتستعملها الإجراءات الفردية
// والجماعية معاً — مسار إلغاء واحد، لا نظام موازٍ. تُستدعى **داخل** معاملة
// مفتوحة، وترمي ALREADY_RESTOCKED / ORDER_NOT_FOUND.
export async function restockOrderInTrx(
  trx: Trx,
  orderId: number,
  adminEmail: string,
  note: string | null,
  targetStatus: "cancelled" | "returned",
  reason: CancellationReason | null
): Promise<void> {
  const [order] = await trx<{ status: string }[]>`
    select status from public.orders where id = ${orderId} for update
  `;
  if (!order) throw new Error("ORDER_NOT_FOUND");
  if (RESTOCKING_STATUSES.includes(order.status as OrderStatus)) {
    throw new Error("ALREADY_RESTOCKED");
  }

  // المحجوز وحده يُرجَع. السطر المكتوب out_of_stock لم يُخصم من المخزون
  // قط (طلب موقع نفدت قطعته، أو تعديل لم تكفِ كميته)، فإرجاعه كان
  // سيُضيف إلى المخزون قطعاً لا وجود لها.
  const items = await trx<
    { product_id: number | null; variant_id: number | null; quantity: number }[]
  >`
    select product_id, variant_id, quantity from public.order_items
    where order_id = ${orderId} and line_status = 'reserved'
  `;

  for (const item of items) {
    if (item.variant_id) {
      await trx`
        update public.product_variants set stock_quantity = stock_quantity + ${item.quantity}
        where id = ${item.variant_id}
      `;
    } else if (item.product_id) {
      await trx`
        update public.products set stock_quantity = stock_quantity + ${item.quantity}
        where id = ${item.product_id}
      `;
    }

    await trx`
      insert into public.stock_movements (
        product_id, variant_id, order_id, quantity_delta, reason
      ) values (
        ${item.product_id}, ${item.variant_id}, ${orderId}, ${item.quantity},
        ${RESTOCK_MOVEMENT_REASON[targetStatus]}
      )
    `;
  }

  // السبب والملاحظة يُحفظان على الطلب نفسه، لا في السجل وحده: السجل
  // `ON DELETE CASCADE`، والتقارير تحتاج عموداً تجمع عليه مباشرة.
  await trx`
    update public.orders
    set status = ${targetStatus},
        cancellation_reason = ${reason},
        cancellation_note = ${note}
    where id = ${orderId}
  `;
  await trx`
    insert into public.order_status_history (order_id, status, note, changed_by)
    values (
      ${orderId}, ${targetStatus}, ${note ?? RESTOCK_DEFAULT_NOTE[targetStatus]}, ${adminEmail}
    )
  `;
}
