// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * مصاريف التوصيل المحصَّلة من الزبون مقابل التكلفة الفعلية:
 * - 0 درهم قيمة صحيحة (توصيل مجاني) ⇒ إنشاء الطرود مسموح، والتحصيل = ثمن المنتجات.
 * - NULL = غير محدَّدة ⇒ ممنوع حتى يحدّدها.
 * - التكلفة الفعلية لا يكتبها OzonExpress أبداً (لا التقدير ولا DELIVERED-PRICE):
 *   تبقى فارغة حتى استيراد الفاتورة، وتساوي مجموع رسوم كل كرطونة فيها (مع الوزن الزائد).
 */

vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn(), isCapiConfigured: () => true, hashForCapi: (v: string) => v }));
vi.mock("@/lib/pixel/sendDeferredPurchase", () => ({ sendDeferredPurchase: vi.fn() }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { createMockOzonClient } = await import("@/lib/ozon/mockClient");
const ship = await import("@/lib/ozon/shipments");
const { extractPdfTextItems } = await import("@/lib/settlements/pdfText");
const { parseOzonExpressInvoice } = await import("@/lib/settlements/ozonExpressInvoice");
const store = await import("@/lib/settlements/settlementStore");
const { buildFakeOzonExpressPdf } = await import("@/lib/settlements/__tests__/fakeOzonExpressPdf");
const { restockOrderInTrx, DeliveredParcelsError } = await import("@/lib/orders/restockOrder");

const RUN = String(Date.now()).slice(-6);
const PHONE = `0677${RUN}`;
/** زبون آخر لاختبار منع إرجاع المخزون بعد تسليم جزئي. */
const PHONE2 = `0688${RUN}`;
const SKU = `OZF-${RUN}`;
const ACTOR = "owner-fee@test.local";
const client = createMockOzonClient();
let productId = 0;
let cityId = 0;
let invoiceId = 0;

async function manualOrder(deliveryFee: number, address = "حي المجاني، زنقة 1", phone = PHONE) {
  const r = await createManualOrder({
    customer: { fullName: "زبون توصيل مجاني", phone, city: "مراكش", address, notes: null },
    source: "whatsapp",
    deliveryFee,
    createdByEmail: "admin@test.local",
    items: [{ productId, variantId: null, quantity: 5 }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.orderId;
}

/** طلبية الموقع: المصاريف والمجموع النهائي فارغان حتى يحدّدهما المسؤول. */
async function websiteOrder(fee: number | null) {
  const [o] = await sql<{ id: number }[]>`
    insert into public.orders (customer_name, customer_phone, customer_city, customer_address, items_subtotal,
      delivery_fee, final_total, status, source, idempotency_key, confirmed_at)
    values ('زبون الموقع', ${PHONE}, 'مراكش', 'حي الموقع', 4970, ${fee}, null, 'confirmed', 'website',
      ${`ozf-${RUN}-${fee}-${Math.random()}`}, now())
    returning id`;
  await sql`
    insert into public.order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot,
      unit_price_snapshot, quantity, line_total, purchase_price_snapshot, line_status)
    values (${o.id}, ${productId}, null, 'قطعة مجانية التوصيل', ${SKU}, 994, 5, 4970, 600, 'reserved')`;
  return Number(o.id);
}

const orderRow = async (id: number) =>
  (await sql<{ status: string; delivery_fee: string | null; final_total: string | null; actual_delivery_cost: string | null }[]>`
    select status, delivery_fee, final_total, actual_delivery_cost from public.orders where id = ${id}`)[0];

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories where is_active order by id limit 1`;
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment,
      purchase_price, sale_price, stock_quantity, status)
    values (${SKU}, ${SKU.toLowerCase()}, ${category.id}, 'قطعة مجانية التوصيل', 'قطعة', 1, 1, 600, 994, 1000, 'published')
    returning id`;
  productId = Number(p.id);
  await ship.ensureCitiesSynced(client);
  cityId = (await sql<{ id: number }[]>`select id from public.ozon_cities where name = 'Marrakech'`)[0].id;
});

afterAll(async () => {
  const ids = (await sql<{ id: number }[]>`select id from public.orders where customer_phone = any(${[PHONE, PHONE2]})`).map((o) => o.id);
  if (invoiceId) {
    await sql`delete from public.carrier_settlement_changes where order_id = any(${ids})`;
    await sql`update public.carrier_parcels set settlement_id = null where invoice_id = ${invoiceId}`;
    await sql`delete from public.carrier_order_settlements where order_id = any(${ids}) or invoice_id = ${invoiceId}`;
    await sql`delete from public.carrier_parcels where invoice_id = ${invoiceId}`;
    await sql`delete from public.carrier_invoices where id = ${invoiceId}`;
  }
  await sql`delete from public.ozon_api_log where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_parcels where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_shipments where order_id = any(${ids})`;
  await sql`delete from public.ozon_mock_parcels where payload->>'phone' = any(${[PHONE, PHONE2]})`;
  await sql`delete from public.order_status_history where order_id = any(${ids})`;
  await sql`delete from public.stock_movements where order_id = any(${ids})`;
  await sql`delete from public.orders where id = any(${ids})`;
  await sql`delete from public.products where sku = ${SKU}`;
});

describe("مصاريف التوصيل 0 درهم ≠ غير محدَّدة", () => {
  test("طلبية يدوية بتوصيل مجاني (0): لا مانع، والتحصيل = ثمن المنتجات (4970 على 5 كرطونات)", async () => {
    const orderId = await manualOrder(0);
    expect(await orderRow(orderId)).toMatchObject({ delivery_fee: "0.00", final_total: "4970.00" });
    const order = (await ship.loadOrderForShipping(orderId))!;
    expect(order.deliveryFeeCents).toBe(0);
    expect(order.payableCents).toBe(497_000);
    expect(ship.shippingBlockers(order)).toEqual([]);

    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: ACTOR }, client);
    expect(r).toMatchObject({ ok: true });
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.codTotalCents).toBe(497_000);
    expect(s.parcels.map((p) => p.codCents)).toEqual([99_400, 99_400, 99_400, 99_400, 99_400]);
  });

  test("طلبية موقع بمصاريف غير محدَّدة (NULL): ممنوعة، ولا يُسجَّل شيء", async () => {
    const orderId = await websiteOrder(null);
    const order = (await ship.loadOrderForShipping(orderId))!;
    expect(order.deliveryFeeCents).toBeNull();
    expect(order.payableCents).toBeNull();
    expect(ship.shippingBlockers(order).join()).toContain("غير محدَّدة");

    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 2, codMode: "equal", actor: ACTOR }, client);
    expect(r).toMatchObject({ ok: false });
    expect(await ship.getActiveShipment(orderId)).toBeNull();
  });

  test("طلبية موقع بمصاريف 0 وبلا مجموع نهائي مخزَّن: مسموحة، والتحصيل = ثمن المنتجات", async () => {
    const orderId = await websiteOrder(0);
    const order = (await ship.loadOrderForShipping(orderId))!;
    expect(order.payableCents).toBe(497_000);
    expect(ship.shippingBlockers(order)).toEqual([]);
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 2, codMode: "equal", actor: ACTOR }, client);
    expect(r).toMatchObject({ ok: true });
    expect((await ship.getActiveShipment(orderId))!.parcels.map((p) => p.codCents)).toEqual([248_500, 248_500]);
  });
});

describe("التكلفة الفعلية = مجموع رسوم الكرطونات فالفاتورة، لا تعريفة الـAPI", () => {
  test("بعد الإنشاء والتتبع حتى «Livré»: التكلفة الفعلية تبقى غير مسجَّلة رغم التقدير", async () => {
    const orderId = await manualOrder(0, "حي التكلفة، زنقة 2");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: ACTOR }, client);
    if (!r.ok) throw new Error(r.error);
    const s0 = (await ship.getActiveShipment(orderId))!;
    expect(s0.estimatedFeeCents).toBeGreaterThan(0); // تقدير للعرض فقط.
    for (let i = 0; i < 4; i++) await ship.refreshOzonTracking(s0.id, client);
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcels.every((p) => p.ozonStatus === "delivered")).toBe(true);

    const o = await orderRow(orderId);
    expect(o.actual_delivery_cost).toBeNull();
    expect(o.status).toBe("confirmed");
    expect((await ship.loadOrderForShipping(orderId))!.actualDeliveryCostCents).toBeNull();

    // الفاتورة: نفس أرقام تتبعنا، كرطونة 4 فيها وزن زائد (55 بدل التعريفة الأساسية).
    await sql`update public.orders set status = 'shipped' where id = ${orderId}`;
    const fees = [35, 35, 35, 55, 35];
    // الرمسة والتسليم بعد تسجيل الطلبية (المطابقة ترفض كرطونة أقدم من الطلبية).
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const pdf = buildFakeOzonExpressPdf({
      number: `VRT-N-${RUN}-FREE`,
      date: day(2),
      parcels: s.parcels.map((p, i) => ({
        code: p.trackingNumber, suffix: "", phone: PHONE, city: "Marrakech",
        cod: p.codCents / 100, fee: fees[i], pickup: day(1), delivery: day(2),
      })),
    });
    const parsed = parseOzonExpressInvoice(await extractPdfTextItems(pdf));
    if (!parsed.ok) throw new Error(parsed.problems.join());
    const reg = await store.registerInvoice({
      parsed: parsed.invoice, bytes: pdf, fileName: "ozon-free.pdf",
      sha256: createHash("sha256").update(pdf).digest("hex"), actor: ACTOR, warnings: parsed.warnings,
    });
    if (!("invoiceId" in reg)) throw new Error("register");
    invoiceId = reg.invoiceId;

    // نفس الهاتف عندو 3 طلبيات مفتوحة أخرى (وحدة بنفس المبلغ 4,970): بالهاتف وحدو غامضة،
    // ولكن رقم التتبع اللي أنشأناه كيحدد الطلبية مباشرة.
    const v = (await store.computeBoard()).orders.find((x) => x.order.id === orderId);
    expect(v).toBeDefined();
    expect(v!.evidence[0]).toContain("رقم التتبع ديال OzonExpress");
    expect(v!.parcels).toHaveLength(5);
    expect(v!.feeCents).toBe(19_500);
    const res = await store.applySettlements({ readyOrderIds: [orderId], approvedOrderIds: [orderId], actor: ACTOR });
    expect(res.applied).toHaveLength(1);

    const after = await orderRow(orderId);
    expect(after.actual_delivery_cost).toBe("195.00"); // 35×4 + 55، وليس تقدير الـAPI.
    expect(Math.round(Number(after.actual_delivery_cost) * 100)).not.toBe(s.estimatedFeeCents);
    expect(after.delivery_fee).toBe("0.00"); // المحصَّل من الزبون يبقى 0.
    expect((await ship.loadOrderForShipping(orderId))!.actualDeliveryCostCents).toBe(19_500);
  });
});

describe("تسليم جزئي: لا إرجاع لمخزون الطلبية كاملة", () => {
  const stock = async () =>
    (await sql<{ s: number }[]>`select stock_quantity as s from public.products where id = ${productId}`)[0].s;

  test("3 من 5 سُلّمت: الإلغاء و«راجعة» مرفوضان، المخزون لا يتحرك، وإلغاء الربط مرفوض", async () => {
    const orderId = await manualOrder(30, "حي الجزئي", PHONE2);
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: ACTOR }, client);
    if (!r.ok) throw new Error(r.error);
    const s = (await ship.getActiveShipment(orderId))!;
    await sql`update public.ozon_parcels set ozon_status = 'delivered' where shipment_id = ${s.id} and seq <= 3`;
    await sql`update public.ozon_parcels set ozon_status = 'returned' where shipment_id = ${s.id} and seq > 3`;
    const before = await stock();

    for (const target of ["returned", "cancelled"] as const) {
      const err = await sql
        .begin((trx) => restockOrderInTrx(trx, orderId, ACTOR, null, target, target === "cancelled" ? "customer_cancelled" : null))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DeliveredParcelsError);
      expect(err).toMatchObject({ delivered: 3, total: 5 });
    }
    expect(await stock()).toBe(before);
    expect((await orderRow(orderId)).status).toBe("confirmed");
    expect(await ship.cancelOzonShipment(s.id, ACTOR, "محاولة")).toMatchObject({ ok: false });
    expect(await ship.getActiveShipment(orderId)).not.toBeNull();
  });

  test("لا كرطونة سُلّمت (كلها راجعة): «راجعة» تُرجع المخزون كالعادة", async () => {
    const orderId = await manualOrder(30, "حي الراجعة", PHONE2);
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 2, codMode: "equal", actor: ACTOR }, client);
    if (!r.ok) throw new Error(r.error);
    const s = (await ship.getActiveShipment(orderId))!;
    await sql`update public.ozon_parcels set ozon_status = 'returned' where shipment_id = ${s.id}`;
    const before = await stock();
    await sql.begin((trx) => restockOrderInTrx(trx, orderId, ACTOR, null, "returned", null));
    expect(await stock()).toBe(before + 5);
    expect((await orderRow(orderId)).status).toBe("returned");
  });
});

describe("حفظ تعديل محتوى الطلب يحافظ على 0 وعلى «غير محدَّدة»", () => {
  test("NULL يبقى NULL (والمجموع النهائي فارغ)، و0 يبقى 0", async () => {
    const { updateOrderLines } = await import("@/lib/orders/updateOrderLines");
    const unset = await websiteOrder(null);
    const free = await websiteOrder(0);
    for (const [id, fee] of [[unset, null], [free, 0]] as const) {
      const r = await updateOrderLines({
        orderId: id,
        items: [{ productId, variantId: null, quantity: 4 }],
        deliveryFee: fee,
        changedByEmail: ACTOR,
        acknowledgeBelowCost: false,
      });
      expect(r).toMatchObject({ ok: true });
    }
    expect(await orderRow(unset)).toMatchObject({ delivery_fee: null, final_total: null });
    expect(await orderRow(free)).toMatchObject({ delivery_fee: "0.00", final_total: "3976.00" });
  });
});

describe("live: طلبيات التجربة فقط", () => {
  test("طلبية غير مكتوبة في OZON_LIVE_ORDERS لا يُسجَّل لها شيء؛ المكتوبة تمرّ", async () => {
    const live = { ...client, mode: "live" as const };
    const orderId = await manualOrder(30, "حي التجربة", PHONE2);
    const [{ n }] = await sql<{ n: string }[]>`select order_number as n from public.orders where id = ${orderId}`;
    const addSpy = vi.spyOn(client, "addParcel");
    const prev = process.env.OZON_LIVE_ORDERS;
    try {
      process.env.OZON_LIVE_ORDERS = "TF-2099-0001";
      const refused = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: ACTOR }, live);
      expect(refused).toMatchObject({ ok: false });
      if (!refused.ok) expect(refused.error).toContain("OZON_LIVE_ORDERS");
      expect(await ship.getActiveShipment(orderId)).toBeNull();
      expect(addSpy).not.toHaveBeenCalled();

      process.env.OZON_LIVE_ORDERS = n;
      const ok = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: ACTOR }, live);
      expect(ok).toMatchObject({ ok: true });

      // «*»: أي طلبية مؤهَّلة أخرى، دون تعديل القائمة.
      process.env.OZON_LIVE_ORDERS = "*";
      const other = await manualOrder(30, "حي الكل", PHONE2);
      expect(await ship.createOzonShipment({ orderId: other, cityId, parcelCount: 1, codMode: "equal", actor: ACTOR }, live)).toMatchObject({ ok: true });
    } finally {
      if (prev === undefined) delete process.env.OZON_LIVE_ORDERS;
      else process.env.OZON_LIVE_ORDERS = prev;
      addSpy.mockRestore();
    }
  });
});
