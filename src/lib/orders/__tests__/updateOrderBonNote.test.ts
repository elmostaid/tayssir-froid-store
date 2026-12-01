// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * «ملاحظة البون» (2026-12-01): نفس orders.customer_notes. إضافة لطلبية بلا
 * ملاحظة، تعديل، حذف. ما كيتبدل حتى شي آخر، ولا حدث لـMeta، والملاحظات
 * الداخلية بوحدها.
 */

const capiSpy = vi.fn();
const deferredSpy = vi.fn();
vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: capiSpy, isCapiConfigured: () => true, hashForCapi: (v: string) => v }));
vi.mock("@/lib/pixel/sendDeferredPurchase", () => ({ sendDeferredPurchase: deferredSpy }));

const { updateOrderBonNote, BON_NOTE_MAX } = await import("@/lib/orders/updateOrderBonNote");

const RUN = String(Date.now()).slice(-6);
const SKU = `BON-${RUN}`;
let productId = 0;
let orderId = 0;
let invoiceId = 0;
let settlementId = 0;

async function fingerprint() {
  const [o] = await sql<{ fp: string }[]>`
    select md5(row(order_number, created_at, source, status, items_subtotal, delivery_fee, final_total,
      actual_delivery_cost, carton_count, meta_purchase_sent_at, customer_name, customer_phone, customer_city,
      customer_address, idempotency_key)::text) as fp
    from public.orders where id = ${orderId}
  `;
  const [items] = await sql<{ fp: string }[]>`
    select md5(string_agg(row(product_id, quantity, unit_price_snapshot, line_total, purchase_price_snapshot, line_status)::text, ',' order by id)) as fp
    from public.order_items where order_id = ${orderId}
  `;
  const [stock] = await sql<{ q: number }[]>`select stock_quantity as q from public.products where id = ${productId}`;
  const [stl] = await sql<{ fp: string }[]>`
    select md5(row(cod_total, fee_total, parcel_ids, outcome, reverted_at)::text) as fp
    from public.carrier_order_settlements where id = ${settlementId}
  `;
  return { order: o.fp, items: items.fp, stock: stock.q, settlement: stl.fp };
}
const noteOf = async () =>
  (await sql<{ n: string | null }[]>`select customer_notes as n from public.orders where id = ${orderId}`)[0].n;
const logs = () =>
  sql<{ status: string; note: string; changed_by: string; changed_at: Date }[]>`
    select status, note, changed_by, changed_at from public.order_status_history
    where order_id = ${orderId} and note like '%ملاحظة البون%' order by id
  `;

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (category_id, sku, slug, name_ar, unit_label, sale_price, purchase_price,
      stock_quantity, min_order_qty, qty_increment, status)
    values (${category.id}, ${SKU}, ${SKU.toLowerCase()}, 'منتج ملاحظة البون', 'قطعة', 100, 60, 30, 1, 1, 'published')
    returning id
  `;
  productId = p.id;
  // طلبية يدوية بلا ملاحظة، عندها تسوية مالية.
  const [o] = await sql<{ id: number }[]>`
    insert into public.orders (customer_name, customer_phone, customer_city, items_subtotal, delivery_fee, final_total,
      status, source, idempotency_key, created_at, confirmed_at, actual_delivery_cost)
    values ('زبون البون', '0633333333', 'مكناس', 100, 35, 135, 'shipped', 'phone_call', ${`bon-${RUN}`},
      '2032-04-01T10:00:00Z', '2032-04-01T10:00:00Z', 35)
    returning id
  `;
  orderId = o.id;
  await sql`
    insert into public.order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot,
      unit_price_snapshot, quantity, line_total, purchase_price_snapshot, line_status)
    values (${orderId}, ${productId}, null, 'منتج ملاحظة البون', ${SKU}, 100, 1, 100, 60, 'reserved')
  `;
  const [inv] = await sql<{ id: number }[]>`
    insert into public.carrier_invoices (carrier, invoice_number, invoice_date, file_sha256, parcel_count,
      total_cod, total_fees, total_net, uploaded_by)
    values ('bigdelivery', ${`BON-${RUN}`}, '2032-04-05', ${createHash("sha256").update(`bon-${RUN}`).digest("hex")}, 1, 135, 35, 100, 'test')
    returning id
  `;
  invoiceId = inv.id;
  const [s] = await sql<{ id: number }[]>`
    insert into public.carrier_order_settlements (order_id, invoice_id, parcel_ids, parcel_count, cod_total,
      fee_total, confidence, decision, settled_by)
    values (${orderId}, ${invoiceId}, '{}', 1, 135, 35, 'high', 'auto', 'test')
    returning id
  `;
  settlementId = s.id;
});

afterAll(async () => {
  await sql`delete from public.carrier_order_settlements where id = ${settlementId}`;
  await sql`delete from public.carrier_invoices where id = ${invoiceId}`;
  await sql`delete from public.order_status_history where order_id = ${orderId}`;
  await sql`delete from public.order_items where order_id = ${orderId}`;
  await sql`delete from public.orders where id = ${orderId}`;
  await sql`delete from public.products where id = ${productId}`;
});

describe("ملاحظة البون", () => {
  let before: Awaited<ReturnType<typeof fingerprint>>;

  test("إضافة ملاحظة لطلبية ما فيها حتى ملاحظة (بسطور متعددة)", async () => {
    before = await fingerprint();
    expect(await noteOf()).toBeNull();
    const r = await updateOrderBonNote({ orderId, note: "  كروة رقم 12\nمرجع: LG-450  ", actor: "owner@test.local" });
    expect(r).toEqual({ ok: true, changed: true });
    expect(await noteOf()).toBe("كروة رقم 12\nمرجع: LG-450");
    const h = await logs();
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ status: "shipped", changed_by: "owner@test.local" });
    expect(h[0].note).toBe("إضافة ملاحظة البون: «بلا ملاحظة» ← «كروة رقم 12\nمرجع: LG-450»");
    expect(h[0].changed_at).toBeInstanceOf(Date);
  });

  test("تعديل: السجل فيه القديمة والجديدة", async () => {
    await updateOrderBonNote({ orderId, note: "كروة رقم 14", actor: "staff@test.local" });
    expect(await noteOf()).toBe("كروة رقم 14");
    const h = await logs();
    expect(h[1].note).toBe("تعديل ملاحظة البون: «كروة رقم 12\nمرجع: LG-450» ← «كروة رقم 14»");
    expect(h[1].changed_by).toBe("staff@test.local");
  });

  test("حفظ بلا تغيير: لا سطر فالسجل", async () => {
    expect(await updateOrderBonNote({ orderId, note: " كروة رقم 14 ", actor: "x" })).toEqual({ ok: true, changed: false });
    expect(await logs()).toHaveLength(2);
  });

  test("ملاحظة طويلة بزاف كترفض وما كيتبدل والو", async () => {
    const r = await updateOrderBonNote({ orderId, note: "x".repeat(BON_NOTE_MAX + 1), actor: "x" });
    expect(r.ok).toBe(false);
    expect(await noteOf()).toBe("كروة رقم 14");
  });

  test("الملاحظة الداخلية بوحدها: ما كتبدلش ملاحظة البون", async () => {
    await sql`
      insert into public.order_status_history (order_id, status, note, changed_by)
      values (${orderId}, 'shipped', 'ملاحظة داخلية: الزبون كيفضّل الصباح', 'owner')
    `;
    expect(await noteOf()).toBe("كروة رقم 14");
  });

  test("حذف (خانة فارغة): الحقل كيرجع NULL، والسجل كيقول حذف", async () => {
    expect(await updateOrderBonNote({ orderId, note: "   ", actor: "x" })).toEqual({ ok: true, changed: true });
    expect(await noteOf()).toBeNull();
    const h = await logs();
    expect(h[h.length - 1].note).toBe("حذف ملاحظة البون: «كروة رقم 14» ← «بلا ملاحظة»");
  });

  test("ما تبدل حتى شي آخر (الحالة، الزبون، السطور، الأثمنة، المخزون، التسوية)، ولا Meta", async () => {
    expect(await fingerprint()).toEqual(before);
    expect(capiSpy).not.toHaveBeenCalled();
    expect(deferredSpy).not.toHaveBeenCalled();
  });
});
