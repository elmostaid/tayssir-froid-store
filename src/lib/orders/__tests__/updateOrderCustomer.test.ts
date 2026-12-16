// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * «تعديل بيانات الزبون» (2026-12-01): الاسم والهاتف والمدينة والعنوان فقط.
 * كل شيء آخر — رقم الطلبية، التاريخ، المصدر، الحالة، السطور، الأثمنة،
 * المخزون، التكاليف، التسويات — كيبقى بالضبط. ولا حدث لـMeta.
 */

const capiSpy = vi.fn();
const deferredSpy = vi.fn();
vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: capiSpy, isCapiConfigured: () => true, hashForCapi: (v: string) => v }));
vi.mock("@/lib/pixel/sendDeferredPurchase", () => ({ sendDeferredPurchase: deferredSpy }));

const { updateOrderCustomer } = await import("@/lib/orders/updateOrderCustomer");

const RUN = String(Date.now()).slice(-6);
const SKU = `UOC-${RUN}`;
let productId = 0;
let orderId = 0;
let settlementId = 0;
let invoiceId = 0;

async function fingerprint() {
  const [o] = await sql<{ fp: string }[]>`
    select md5(row(order_number, created_at, source, status, items_subtotal, delivery_fee, final_total,
      actual_delivery_cost, carton_count, meta_purchase_sent_at, customer_notes, idempotency_key)::text) as fp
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
  const [moves] = await sql<{ n: number }[]>`select count(*)::int as n from public.stock_movements where product_id = ${productId}`;
  return { order: o.fp, items: items.fp, stock: stock.q, settlement: stl.fp, moves: moves.n };
}

async function customer() {
  const [o] = await sql<{ customer_name: string; customer_phone: string; customer_city: string; customer_address: string | null }[]>`
    select customer_name, customer_phone, customer_city, customer_address from public.orders where id = ${orderId}
  `;
  return o;
}

async function historyNotes() {
  return sql<{ status: string; note: string; changed_by: string; changed_at: Date }[]>`
    select status, note, changed_by, changed_at from public.order_status_history
    where order_id = ${orderId} and note like 'تعديل بيانات الزبون%' order by id
  `;
}

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (category_id, sku, slug, name_ar, unit_label, sale_price, purchase_price,
      stock_quantity, min_order_qty, qty_increment, status)
    values (${category.id}, ${SKU}, ${SKU.toLowerCase()}, 'منتج تعديل زبون', 'قطعة', 100, 60, 40, 1, 1, 'published')
    returning id
  `;
  productId = p.id;
  const [o] = await sql<{ id: number }[]>`
    insert into public.orders (customer_name, customer_phone, customer_city, customer_address, items_subtotal,
      delivery_fee, final_total, status, source, idempotency_key, created_at, confirmed_at, actual_delivery_cost,
      meta_purchase_sent_at)
    values ('زبون قديم', '0611111111', 'فاس', null, 200, 35, 235, 'delivered', 'website', ${`uoc-${RUN}`},
      '2032-03-01T10:00:00Z', '2032-03-01T10:00:00Z', 35, '2032-03-02T10:00:00Z')
    returning id
  `;
  orderId = o.id;
  await sql`
    insert into public.order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot,
      unit_price_snapshot, quantity, line_total, purchase_price_snapshot, line_status)
    values (${orderId}, ${productId}, null, 'منتج تعديل زبون', ${SKU}, 100, 2, 200, 60, 'reserved')
  `;
  // تسوية مالية سابقة على هاد الطلبية: خاصها تبقى كيف هي.
  const [inv] = await sql<{ id: number }[]>`
    insert into public.carrier_invoices (carrier, invoice_number, invoice_date, file_sha256, parcel_count,
      total_cod, total_fees, total_net, uploaded_by)
    values ('bigdelivery', ${`UOC-${RUN}`}, '2032-03-05', ${createHash("sha256").update(`uoc-${RUN}`).digest("hex")}, 1, 235, 35, 200, 'test')
    returning id
  `;
  invoiceId = inv.id;
  const [s] = await sql<{ id: number }[]>`
    insert into public.carrier_order_settlements (order_id, invoice_id, parcel_ids, parcel_count, cod_total,
      fee_total, confidence, decision, settled_by)
    values (${orderId}, ${invoiceId}, '{}', 1, 235, 35, 'high', 'auto', 'test')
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

describe("تعديل بيانات الزبون", () => {
  let before: Awaited<ReturnType<typeof fingerprint>>;

  test("كيبدّل الأربعة خانات، وكيزيد عنوان كان «غير محدد»", async () => {
    before = await fingerprint();
    const r = await updateOrderCustomer({
      orderId, fullName: "  زبون جديد  ", phone: "٠٧ ٢٢ ٣٣ ٤٤ ٥٥", city: "طنجة", address: "حي المسيرة، زنقة 5", actor: "owner@test.local",
    });
    expect(r).toEqual({ ok: true, changed: true });
    expect(await customer()).toEqual({
      customer_name: "زبون جديد", customer_phone: "0722334455", customer_city: "طنجة", customer_address: "حي المسيرة، زنقة 5",
    });
  });

  test("ما تبدل حتى شي آخر: الطلبية، السطور، المخزون، التسوية، حركات المخزون", async () => {
    expect(await fingerprint()).toEqual(before);
  });

  test("السجل: القيم القديمة والجديدة، شكون، وإمتى — بنفس الحالة", async () => {
    const h = await historyNotes();
    expect(h).toHaveLength(1);
    expect(h[0].status).toBe("delivered");
    expect(h[0].changed_by).toBe("owner@test.local");
    expect(h[0].changed_at).toBeInstanceOf(Date);
    expect(h[0].note).toContain("الاسم: «زبون قديم» ← «زبون جديد»");
    expect(h[0].note).toContain("الهاتف: «0611111111» ← «0722334455»");
    expect(h[0].note).toContain("المدينة: «فاس» ← «طنجة»");
    expect(h[0].note).toContain("العنوان: «غير محدد» ← «حي المسيرة، زنقة 5»");
  });

  test("رقم غالط كيترفض وما كيتبدل والو", async () => {
    const r = await updateOrderCustomer({ orderId, fullName: "زبون جديد", phone: "0812345678", city: "طنجة", address: "", actor: "x" });
    expect(r).toMatchObject({ ok: false, errors: [{ field: "phone" }] });
    expect((await customer()).customer_phone).toBe("0722334455");
    expect(await historyNotes()).toHaveLength(1);
  });

  test("خانات فارغة كترفض (الاسم والمدينة والهاتف)", async () => {
    const r = await updateOrderCustomer({ orderId, fullName: " ", phone: "", city: "", address: "", actor: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.field).sort()).toEqual(["city", "fullName", "phone"]);
  });

  test("حفظ بلا تغيير: لا تحديث ولا سطر فالسجل", async () => {
    const r = await updateOrderCustomer({
      orderId, fullName: "زبون جديد", phone: "0722334455", city: "طنجة", address: "حي المسيرة، زنقة 5", actor: "x",
    });
    expect(r).toEqual({ ok: true, changed: false });
    expect(await historyNotes()).toHaveLength(1);
  });

  test("تبديل خانة وحدة: السجل كيذكر غير هي؛ والعنوان الفارغ كيرجع «غير محدد»", async () => {
    await updateOrderCustomer({ orderId, fullName: "زبون جديد", phone: "+212722334455", city: "طنجة", address: "  ", actor: "x" });
    const h = await historyNotes();
    expect(h).toHaveLength(2);
    expect(h[1].note).toContain("العنوان: «حي المسيرة، زنقة 5» ← «غير محدد»");
    expect(h[1].note).toContain("الهاتف: «0722334455» ← «+212722334455»");
    expect(h[1].note).not.toContain("الاسم");
    expect((await customer()).customer_address).toBeNull();
  });

  test("لا Purchase ولا CAPI، والتسوية والمخزون كما كانو", async () => {
    expect(capiSpy).not.toHaveBeenCalled();
    expect(deferredSpy).not.toHaveBeenCalled();
    expect(await fingerprint()).toEqual(before);
  });
});
