// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * Commentaire على التيكيت = ملاحظة المالك الاختيارية، بنفس النص لكل الكرطونات.
 * فارغة افتراضياً؛ لا رقم طلبية ولا رقم كرطونة تلقائياً. الربط الداخلي يبقى.
 */

vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn(), isCapiConfigured: () => true, hashForCapi: (v: string) => v }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { createMockOzonClient } = await import("@/lib/ozon/mockClient");
const ship = await import("@/lib/ozon/shipments");

const RUN = String(Date.now()).slice(-6);
const PHONE = `0611${RUN}`;
const SKU = `OZN-NOTE-${RUN}`;
const NOTE = "هذه الطلبية فيها 4 كرطونات، المرجو تسليمها مجتمعة";
const client = createMockOzonClient();
let productId = 0;
let cityId = 0;

async function newOrder(address: string) {
  const r = await createManualOrder({
    customer: { fullName: "زبون الملاحظة", phone: PHONE, city: "مراكش", address, notes: null },
    source: "whatsapp",
    deliveryFee: 30,
    createdByEmail: "admin@test.local",
    items: [{ productId, variantId: null, quantity: 4 }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const [o] = await sql<{ n: string }[]>`select order_number as n from public.orders where id = ${r.orderId}`;
  return { orderId: r.orderId, orderNumber: o.n };
}
const sentNotes = async (shipmentId: number) =>
  (await sql<{ tn: string; note: string }[]>`
    select m.tracking_number as tn, m.payload->>'note' as note
    from public.ozon_mock_parcels m join public.ozon_parcels p on p.tracking_number = m.tracking_number
    where p.shipment_id = ${shipmentId} and m.status_step >= 0 order by p.seq`);

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories where is_active order by id limit 1`;
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment,
      purchase_price, sale_price, stock_quantity, status)
    values (${SKU}, ${SKU.toLowerCase()}, ${category.id}, 'قطعة الملاحظة', 'قطعة', 1, 1, 100, 250, 1000, 'published')
    returning id`;
  productId = Number(p.id);
  await ship.ensureCitiesSynced(client);
  cityId = (await sql<{ id: number }[]>`select id from public.ozon_cities where name = 'Marrakech'`)[0].id;
});

afterAll(async () => {
  const ids = (await sql<{ id: number }[]>`select id from public.orders where customer_phone = ${PHONE}`).map((o) => o.id);
  await sql`delete from public.ozon_mock_parcels where payload->>'phone' = ${PHONE}`;
  await sql`delete from public.ozon_api_log where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_parcels where shipment_id in (select id from public.ozon_shipments where order_id = any(${ids}))`;
  await sql`delete from public.ozon_shipments where order_id = any(${ids})`;
  await sql`delete from public.order_status_history where order_id = any(${ids})`;
  await sql`delete from public.stock_movements where order_id = any(${ids})`;
  await sql`delete from public.orders where id = any(${ids})`;
  await sql`delete from public.products where sku = ${SKU}`;
});

describe("Commentaire = ملاحظة المالك فقط", () => {
  test("ملاحظة مكتوبة: نفس النص لكل الكرطونات الأربع، بلا رقم طلبية ولا رقم كرطونة", async () => {
    const { orderId, orderNumber } = await newOrder("حي الملاحظة، رقم 4");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 4, codMode: "equal", note: `  ${NOTE}\n`, actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcelNote).toBe(NOTE);
    const notes = await sentNotes(s.id);
    expect(notes).toHaveLength(4);
    expect(notes.every((n) => n.note === NOTE)).toBe(true);
    const digits = orderNumber.replace(/\D/g, "");
    expect(notes.some((n) => n.note.includes(orderNumber) || n.note.includes(digits) || /carton|كرطونة \d/i.test(n.note))).toBe(false);
    // الربط الداخلي محفوظ: الإرسالية مربوطة بالطلبية، وأرقام التتبع فيها رقم الطلبية والكرطونة.
    expect(s.orderId).toBe(orderId);
    expect(s.parcels.map((p) => p.trackingNumber)).toEqual([1, 2, 3, 4].map((k) => `TF${digits}G1C${k}`));
  });

  test("الخانة فارغة (أو مسافات فقط): Commentaire فارغ لكل الكرطونات", async () => {
    for (const note of [undefined, "", "   \n  "]) {
      const { orderId } = await newOrder(`حي الفراغ ${String(note).length}`);
      const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 2, codMode: "equal", note, actor: "o" }, client);
      if (!r.ok) throw new Error(r.error);
      const s = (await ship.getActiveShipment(orderId))!;
      expect(s.parcelNote).toBeNull();
      expect((await sentNotes(s.id)).map((n) => n.note)).toEqual(["", ""]);
    }
  });

  test("«متابعة» بعد انقطاع تُرسل نفس الملاحظة للكرطونات الباقية", async () => {
    const { orderId } = await newOrder("حي الانقطاع MOCK:LOST@2");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 3, codMode: "equal", note: NOTE, actor: "o" }, client);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.created).toBeLessThan(3);
    for (let i = 0; i < 4; i++) {
      const s = (await ship.getActiveShipment(orderId))!;
      if (s.parcels.every((p) => p.requestState === "created")) break;
      await ship.runShipment(s.id, client);
    }
    const s = (await ship.getActiveShipment(orderId))!;
    expect(s.parcels.every((p) => p.requestState === "created")).toBe(true);
    const notes = await sentNotes(s.id);
    expect(notes).toHaveLength(3);
    expect(notes.every((n) => n.note === NOTE)).toBe(true);
  });

  test("ملاحظة أطول من 200 حرف: مرفوضة، ولا يُسجَّل شيء", async () => {
    const { orderId } = await newOrder("حي الطول");
    const r = await ship.createOzonShipment({ orderId, cityId, parcelCount: 1, codMode: "equal", note: "م".repeat(201), actor: "o" }, client);
    expect(r).toMatchObject({ ok: false });
    expect(await ship.getActiveShipment(orderId)).toBeNull();
  });

  test("normalizeParcelNote", () => {
    expect(ship.normalizeParcelNote("  سطر\nثاني  ")).toBe("سطر ثاني");
    expect(ship.normalizeParcelNote("")).toBeNull();
    expect(ship.normalizeParcelNote(null)).toBeNull();
  });
});
