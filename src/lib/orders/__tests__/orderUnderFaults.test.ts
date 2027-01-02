import net from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import postgres from "postgres";

/**
 * الطلبية والمخزون تحت أعطال حقيقية على مستوى المقبس.
 *
 * بين التطبيق وقاعدة الاختبار وكيل TCP يؤخّر الأجوبة أو يقطع الاتصال لحظة
 * COMMIT. الفحص دائماً من اتصال مستقل لا يمرّ عبر الوكيل: كم طلبية وُجدت
 * فعلاً، وكم خُصم من المخزون فعلاً.
 */
const realUrl = process.env.DATABASE_URL!;
const upstream = new URL(realUrl);
const direct = postgres(realUrl, { max: 2 });

vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn(async () => ({ sent: false })) }));

const proxy = {
  port: 0,
  /** تأخير أجوبة القاعدة: على كل الاتصالات، أو على الفردية منها وحدها. */
  delayMs: 0,
  delayOddOnly: false,
  /** اقطع بعد وصول COMMIT إلى القاعدة وقبل أن يعود جوابه. */
  cutAtCommit: false,
  cuts: 0,
  connections: 0,
};
const sockets = new Set<net.Socket>();
const server = net.createServer((client) => {
  const odd = (proxy.connections += 1) % 2 === 1;
  const db = net.connect(Number(upstream.port || 5432), upstream.hostname);
  let muted = false;
  for (const s of [client, db]) {
    sockets.add(s);
    s.on("error", () => {});
    s.on("close", () => {
      sockets.delete(s);
      client.destroy();
      db.destroy();
    });
  }
  client.on("data", (chunk) => {
    db.write(chunk);
    if (proxy.cutAtCommit && chunk.includes("commit")) {
      proxy.cutAtCommit = false;
      proxy.cuts += 1;
      muted = true;
      setTimeout(() => client.destroy(), 150);
    }
  });
  db.on("data", (chunk) => {
    if (muted) return;
    if (proxy.delayMs && (odd || !proxy.delayOddOnly)) setTimeout(() => !muted && client.writable && client.write(chunk), proxy.delayMs);
    else client.write(chunk);
  });
});

const SKU = "TEST-FAULTS-001";
const PHONE = "060077";
let productId = 0;
let phone = 0;
let createOrder: typeof import("@/lib/orders/createOrder").createOrder;

const input = (idempotencyKey: string, customerPhone: string) => ({
  items: [{ productId, variantId: null, quantity: 3 }],
  customer: { fullName: "زبون اختبار", phone: customerPhone, city: "مراكش", address: "", notes: null },
  idempotencyKey,
});
const nextPhone = () => `${PHONE}${String(++phone).padStart(4, "0")}`;
const stock = async () =>
  (await direct`select stock_quantity from public.products where id = ${productId}`)[0].stock_quantity as number;
const ordersFor = async (key: string) =>
  (await direct`select count(*)::int as n from public.orders where idempotency_key = ${key}`)[0].n as number;

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  proxy.port = (server.address() as net.AddressInfo).port;
  const url = new URL(realUrl);
  url.hostname = "127.0.0.1";
  url.port = String(proxy.port);
  process.env.DATABASE_URL = url.toString();
  process.env.DB_READ_RETRY_AFTER_MS = "250";
  delete globalThis.__tayssirDbGuard;
  vi.resetModules();
  ({ createOrder } = await import("@/lib/orders/createOrder"));

  const [category] = await direct`select id from public.categories order by id limit 1`;
  await direct`delete from public.products where sku = ${SKU}`;
  const [product] = await direct`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty,
      qty_increment, purchase_price, sale_price, stock_quantity, status)
    values (${SKU}, 'test-faults-001', ${category.id}, 'منتج أعطال', 'قطعة', 1, 1, 10, 20, 1000, 'published')
    returning id
  `;
  productId = Number(product.id);
});

beforeEach(() => {
  Object.assign(proxy, { delayMs: 0, delayOddOnly: false, cutAtCommit: false, cuts: 0 });
});

afterAll(async () => {
  const { dbGuard } = await import("@/lib/db");
  await dbGuard.reset();
  await direct`delete from public.orders where customer_phone like ${PHONE + "%"}`;
  await direct`delete from public.products where sku = ${SKU}`;
  await direct.end({ timeout: 1 });
  for (const s of sockets) s.destroy();
  server.close();
  process.env.DATABASE_URL = realUrl;
  delete process.env.DB_READ_RETRY_AFTER_MS;
  delete globalThis.__tayssirDbGuard;
});

describe("لا طلبية مكررة ولا خصم مزدوج", () => {
  test("قاعدة بطيئة تُطلق إعادة كل القراءات: طلبية واحدة وخصم واحد", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const before = await stock();
    proxy.delayMs = 700;
    proxy.delayOddOnly = true;
    const key = randomUUID();
    const result = await createOrder(input(key, nextPhone()));
    proxy.delayMs = 0;

    // إعادة المحاولة وقعت فعلاً وأنقذت قراءة — وإلا فالاختبار لا يثبت شيئاً.
    expect(log.mock.calls.flat().join("\n")).toContain('"result":"recovered"');
    expect(result.ok).toBe(true);
    expect(await ordersFor(key)).toBe(1);
    expect(await stock()).toBe(before - 3);
    log.mockRestore();
  }, 30_000);

  test("ثمانية إرسالات متزامنة بنفس المفتاح تحت البطء: طلبية واحدة وخصم واحد", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const before = await stock();
    proxy.delayMs = 120;
    const key = randomUUID();
    const phones = Array.from({ length: 8 }, nextPhone);
    const results = await Promise.all(phones.map((p) => createOrder(input(key, p))));
    proxy.delayMs = 0;

    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => (r.ok ? r.publicReference : "x"))).size).toBe(1);
    expect(await ordersFor(key)).toBe(1);
    expect(await stock()).toBe(before - 3);
    log.mockRestore();
  }, 30_000);

  test("الاتصال ينقطع بعد COMMIT وقبل جوابه: لا إعادة تلقائية، وضغطة الزبون الثانية تجد نفس الطلبية", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const before = await stock();
    const key = randomUUID();
    const customerPhone = nextPhone();
    proxy.cutAtCommit = true;
    const first = await createOrder(input(key, customerPhone));
    expect(proxy.cuts).toBe(1);
    expect(first.ok).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(await ordersFor(key)).toBe(1);
    expect(await stock()).toBe(before - 3);

    const second = await createOrder(input(key, customerPhone));
    expect(second.ok).toBe(true);
    expect(await ordersFor(key)).toBe(1);
    expect(await stock()).toBe(before - 3);
    error.mockRestore();
  }, 30_000);
});
