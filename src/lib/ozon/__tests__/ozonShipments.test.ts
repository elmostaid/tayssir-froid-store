import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

// الطلب اليدوي لا يُرسل Purchase — نعزل CAPI كما في manualOrders.test.ts.
vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn() }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { createMockOzonClient } = await import("@/lib/ozon/mockClient");
const ship = await import("@/lib/ozon/shipments");

const PHONE = "0655123987";
const SKU = "OZN-TEST-001";
const client = createMockOzonClient();
let productId = 0;
let cityId = 0;

async function newOrder(address: string) {
  const r = await createManualOrder({
    customer: { fullName: "زبون OzonExpress", phone: PHONE, city: "مراكش", address, notes: null },
    source: "whatsapp",
    deliveryFee: 30,
    createdByEmail: "admin@test.local",
    items: [{ productId, variantId: null, quantity: 5 }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.orderId;
}

const snapshot = async (orderId: number) => {
  const [o] = await sql<{ status: string; final_total: string; actual_delivery_cost: string | null; carton_count: number | null }[]>`
    select status, final_total, actual_delivery_cost, carton_count from public.orders where id = ${orderId}`;
  const [{ stock }] = await sql<{ stock: number }[]>`select stock_quantity as stock from public.products where id = ${productId}`;
  const [{ moves }] = await sql<{ moves: number }[]>`select count(*)::int as moves from public.stock_movements where order_id = ${orderId}`;
  const [{ settlements }] = await sql<{ settlements: number }[]>`
    select count(*)::int as settlements from public.carrier_order_settlements where order_id = ${orderId}`;
  return { ...o, stock, moves, settlements };
};
const mockCount = async (orderNumberDigits: string) =>
  (await sql<{ n: number }[]>`
    select count(*)::int as n from public.ozon_mock_parcels where tracking_number like ${`TF${orderNumberDigits}%`} and status_step >= 0`)[0].n;
const digitsOf = async (orderId: number) =>
  (await sql<{ n: string }[]>`select order_number as n from public.orders where id = ${orderId}`)[0].n.replace(/\D/g, "");

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories where is_active order by id limit 1`;
  // 994 × 5 = 4970 + 30 توصيل = 5000 درهم.
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment,
      purchase_price, sale_price, stock_quantity, status)
    values (${SKU}, 'ozn-test-001', ${category.id}, 'قطعة كبيرة', 'قطعة', 1, 1, 600, 994, 1000, 'published')
    returning id`;
  productId = Number(p.id);
  await ship.ensureCitiesSynced(client);
  const [city] = await sql<{ id: number }[]>`select id from public.ozon_cities where name = 'Marrakech'`;
  cityId = city.id;
});

afterAll(async () => {
  const orders = await sql<{ id: number }[]>`select id from public.orders where customer_phone = ${PHONE}`;
  const ids = orders.map((o) => o.id);
  await sql`delete from public.ozon_api_log where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_parcels where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_shipments where order_id = any(${ids})`;
  await sql`delete from public.ozon_mock_parcels where payload->>'phone' = ${PHONE}`;
  await sql`delete from public.orders where id = any(${ids})`;
  await sql`delete from public.products where sku = ${SKU}`;
});

describe("طلبية 5000 درهم على 5 كرطونات", () => {
  test("5 طرود × 1000، أرقام تتبعنا، بون محفوظ — ولا شيء آخر يتغيّر في الطلبية", async () => {
    const orderId = await newOrder("حي الاختبار، زنقة 5");
    const before = await snapshot(orderId);
    expect(before.final_total).toBe("5000.00");

    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: "owner@test" }, client);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary).toMatchObject({ total: 5, created: 5, unknown: 0, failed: 0, deliveryNote: "saved" });

    const s = (await ship.getActiveShipment(orderId))!;
    const d = await digitsOf(orderId);
    expect(s.parcels.map((p) => p.codCents)).toEqual([100_000, 100_000, 100_000, 100_000, 100_000]);
    expect(s.parcels.map((p) => p.trackingNumber)).toEqual([1, 2, 3, 4, 5].map((k) => `TF${d}G1C${k}`));
    expect(s.parcels.every((p) => p.requestState === "created" && p.ozonStatus === "new")).toBe(true);
    expect(s.deliveryNoteRef).toMatch(/^MOCKBL/);
    expect(s.deliveryNoteSaved).toBe(true);
    const [{ price }] = await sql<{ price: string }[]>`select delivered_price as price from public.ozon_cities where id = ${cityId}`;
    expect(s.estimatedFeeCents).toBe(5 * Math.round(Number(price) * 100)); // تعريفة أساسية × 5 — تقدير فقط.
    const [dn] = await sql<{ codes: string[]; saved: boolean }[]>`select codes, saved from public.ozon_mock_delivery_notes where ref = ${s.deliveryNoteRef}`;
    expect(dn.codes.sort()).toEqual(s.parcels.map((p) => p.trackingNumber).sort());
    expect(await mockCount(d)).toBe(5);

    const after = await snapshot(orderId);
    expect(after).toEqual({ ...before, carton_count: 5 }); // الحالة والمخزون والتكلفة الفعلية والتسويات كما هي.
    expect(after.status).toBe("confirmed"); // ليست «تم الإرسال» قبل التسليم الفعلي.
    expect(after.actual_delivery_cost).toBeNull();
  });

  test("إعادة الطباعة لا تُنشئ شيئاً: المتابعة بعد الاكتمال لا تنادي الإنشاء", async () => {
    const orderId = await newOrder("حي الطباعة");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 2, codMode: "equal", actor: "owner@test" }, client);
    if (!r.ok) throw new Error(r.error);
    const spy = vi.spyOn(client, "addParcel");
    const dnSpy = vi.spyOn(client, "addDeliveryNote");
    await ship.runShipment(r.shipmentId, client);
    expect(spy).not.toHaveBeenCalled();
    expect(dnSpy).not.toHaveBeenCalled();
    spy.mockRestore();
    dnSpy.mockRestore();
  });

  test("توزيع يدوي: المجموع يجب أن يساوي 5000 بالضبط", async () => {
    const orderId = await newOrder("حي اليدوي");
    const bad = await ship.createOzonShipment(
      { orderId, cityId, parcelCount: 5, codMode: "manual", amountsCents: [200_000, 100_000, 100_000, 50_000, 40_000], actor: "o" }, client);
    expect(bad).toMatchObject({ ok: false });
    if (!bad.ok) expect(bad.error).toContain("لا يساوي");
    expect(await ship.getActiveShipment(orderId)).toBeNull(); // لا شيء سُجّل.
    const good = await ship.createOzonShipment(
      { orderId, cityId, parcelCount: 5, codMode: "manual", amountsCents: [200_000, 100_000, 100_000, 50_000, 50_000], actor: "o" }, client);
    expect(good.ok).toBe(true);
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcels.map((p) => p.codCents)).toEqual([200_000, 100_000, 100_000, 50_000, 50_000]);
    expect(s.codMode).toBe("manual");
  });
});

describe("منع التكرار", () => {
  test("نقرتان في نفس اللحظة ← إرسالية واحدة و5 طرود فقط", async () => {
    const orderId = await newOrder("حي النقرتين");
    const input = { orderId, cityId, parcelCount: 5, codMode: "equal" as const, actor: "o" };
    const [a, b] = await Promise.all([ship.createOzonShipment(input, client), ship.createOzonShipment(input, client)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    const failed = a.ok ? b : a;
    if (!failed.ok) expect(failed.error).toContain("مسجّلة أصلاً");
    expect(await mockCount(await digitsOf(orderId))).toBe(5);
  });

  test("تشغيلان متزامنان لنفس الإرسالية لا يرسلان نفس الكرطونة مرتين", async () => {
    const orderId = await newOrder("حي التشغيلين MOCK:DOWN");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 3, codMode: "equal", actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    for (let i = 0; i < 8; i++) await Promise.all([ship.runShipment(r.shipmentId, client), ship.runShipment(r.shipmentId, client)]);
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcels.every((p) => p.requestState === "created")).toBe(true);
    expect(await mockCount(await digitsOf(orderId))).toBe(3);
  });

  test("ضاع الجواب بعد الإنشاء (LOST@3) ← «غير معروف»، ثم التحقق يجده: لا نسخة ثانية", async () => {
    const orderId = await newOrder("حي الضياع MOCK:LOST@3");
    const d = await digitsOf(orderId);
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toMatchObject({ created: 2, unknown: 1, pending: 2, deliveryNote: "pending" });
    expect(await mockCount(d)).toBe(3); // الثالثة أُنشئت فعلاً عند OzonExpress.

    const addSpy = vi.spyOn(client, "addParcel");
    const second = await ship.runShipment(r.shipmentId, client);
    expect(second).toMatchObject({ created: 5, unknown: 0, deliveryNote: "saved" });
    // الثالثة لم تُرسل مرة ثانية: فقط 4 و5.
    expect(addSpy.mock.calls.map((c) => c[0].trackingNumber)).toEqual([`TF${d}G1C4`, `TF${d}G1C5`]);
    addSpy.mockRestore();
    expect(await mockCount(d)).toBe(5);
  });

  test("حتى لو أُعيد إرسال نفس الرقم بالخطأ، OzonExpress الوهمي يرفضه (رقمنا فريد)", async () => {
    const r = await client.addParcel({
      trackingNumber: "TFDUPLICATEG1C1", receiver: "x", phone: PHONE, cityId, address: "a", note: "Carton 1/1",
      price: 10, declaredValue: null, nature: "n", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(r.kind).toBe("ok");
    const again = await client.addParcel({
      trackingNumber: "TFDUPLICATEG1C1", receiver: "x", phone: PHONE, cityId, address: "a", note: "Carton 1/1",
      price: 10, declaredValue: null, nature: "n", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(again).toMatchObject({ kind: "rejected" });
  });

  test("«قيد الإرسال» عالق (توقّف الخادم أثناء النداء) ← يُعامل «غير معروف» ويُتحقق منه", async () => {
    const orderId = await newOrder("حي العالق");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: "o" }, client, { budgetMs: -1 });
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.pending).toBe(1); // الميزانية انتهت قبل أي إرسال.
    await sql`update public.ozon_parcels set request_state = 'sending', sending_at = now() - interval '5 minutes'
      where shipment_id = ${r.shipmentId}`;
    const s = await ship.runShipment(r.shipmentId, client);
    expect(s).toMatchObject({ created: 1, unknown: 0 }); // not_found ← أُعيد بنفس الرقم ← أُنشئ.
    expect(await mockCount(await digitsOf(orderId))).toBe(1);
  });
});

describe("فشل الاتصال والرفض", () => {
  test("انقطاع قبل الوصول (DOWN) ← لا شيء يُنشأ مرتين، وكل «متابعة» تكمل بأمان", async () => {
    const orderId = await newOrder("حي الانقطاع MOCK:DOWN");
    const d = await digitsOf(orderId);
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toMatchObject({ created: 0, unknown: 1, pending: 4 });
    expect(await mockCount(d)).toBe(0);
    let last = r.summary;
    for (let i = 0; i < 10 && last.created < 5; i++) last = await ship.runShipment(r.shipmentId, client);
    expect(last).toMatchObject({ created: 5, deliveryNote: "saved" });
    expect(await mockCount(d)).toBe(5);
  });

  test("رفض صريح للكرطونة 2 ← تتوقف، السبب ظاهر؛ إلغاء الربط ثم إعادة الإنشاء بجيل جديد", async () => {
    const orderId = await newOrder("حي الرفض MOCK:REJECT@2");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 3, codMode: "equal", actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toMatchObject({ created: 1, failed: 1, pending: 1 });
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcels[1].lastError).toContain("refusé");
    // لا إنشاء ثانٍ فوق إرسالية فعّالة.
    const dup = await ship.createOzonShipment({ orderId, cityId, parcelCount: 3, codMode: "equal", actor: "o" }, client);
    expect(dup.ok).toBe(false);
    expect((await ship.cancelOzonShipment(s.id, "o", "")).ok).toBe(false); // السبب إجباري.
    expect((await ship.cancelOzonShipment(s.id, "o", "حذفتُها من لوحة OzonExpress")).ok).toBe(true);
    await sql`update public.orders set customer_address = 'حي الرفض بعد التصحيح' where id = ${orderId}`;
    const again = await ship.createOzonShipment({ orderId, cityId, parcelCount: 3, codMode: "equal", actor: "o" }, client);
    expect(again.ok).toBe(true);
    const s2 = (await ship.getActiveShipment(orderId))!;
    expect(s2.generation).toBe(2);
    expect(s2.parcels[0].trackingNumber).toMatch(/G2C1$/);
  });

  test("شروط قبل أي إنشاء: الحالة، المبلغ، الهاتف، العنوان", async () => {
    const orderId = await newOrder("حي الشروط");
    await sql`update public.orders set status = 'new' where id = ${orderId}`;
    const r1 = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: "o" }, client);
    expect(r1.ok).toBe(false);
    await sql`update public.orders set status = 'preparing', customer_address = '  ' where id = ${orderId}`;
    const r2 = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: "o" }, client);
    expect(r2.ok === false && r2.error).toContain("عنوان");
    await sql`update public.orders set customer_address = 'ok', customer_phone = '12345' where id = ${orderId}`;
    const r3 = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", actor: "o" }, client);
    expect(r3.ok === false && r3.error).toContain("هاتف");
    await sql`update public.orders set customer_phone = ${PHONE} where id = ${orderId}`;
    const r4 = await ship.createOzonShipment({ orderId, cityId: 999_999, parcelCount: 1, codMode: "equal", actor: "o" }, client);
    expect(r4.ok === false && r4.error).toContain("مدينة");
    const r5 = await ship.createOzonShipment({ orderId, cityId, parcelCount: 21, codMode: "equal", actor: "o" }, client);
    expect(r5.ok).toBe(false);
    expect(await ship.getActiveShipment(orderId)).toBeNull();
  });
});

describe("التسليم الجزئي", () => {
  test("3 سُلّمت · 1 رفضها الزبون · 1 راجعة — والطلبية والمخزون لا يتغيّران", async () => {
    const orderId = await newOrder("حي الجزئي MOCK:PARTIAL");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 5, codMode: "equal", actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    const before = await snapshot(orderId);
    let t = await ship.refreshOzonTracking(r.shipmentId, client);
    expect(t.message).toBe("5 في الطريق"); // Ramassé
    t = await ship.refreshOzonTracking(r.shipmentId, client);
    t = await ship.refreshOzonTracking(r.shipmentId, client);
    expect(t.counts).toEqual({ delivered: 3, refused: 1, returned: 1 });
    expect(t.message).toBe("3 من 5 سُلّمت · 1 رفضها الزبون · 1 راجعة");
    // حالة نهائية: لا تتبع بعد للمسلَّمة والراجعة، والمرفوضة تبقى تحت المتابعة.
    const trackSpy = vi.spyOn(client, "tracking");
    await ship.refreshOzonTracking(r.shipmentId, client);
    expect(trackSpy.mock.calls[0][0]).toHaveLength(1);
    trackSpy.mockRestore();
    expect(await snapshot(orderId)).toEqual(before);
  });
});

describe("المدن", () => {
  test("الاقتراح لا يختار تلقائياً، والاختيار البشري يُتذكَّر", async () => {
    const opts = await ship.cityOptionsFor("وجدة");
    const names = opts.suggestedIds.map((id) => opts.cities.find((c) => c.id === id)!.name);
    expect(names).toContain("Oujda");
    expect(names.some((n) => /jadida/i.test(n))).toBe(true); // لهذا لا اختيار تلقائي.
    const mk = await ship.cityOptionsFor("مراكش");
    expect(mk.rememberedId).toBe(cityId); // اختيرت في الاختبارات أعلاه لنص «مراكش».
  });
});
