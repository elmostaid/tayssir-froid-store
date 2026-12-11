// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { sql } from "@/lib/db";
import { createOrder } from "@/lib/orders/createOrder";
import { decideBulk, runBulkOrders } from "@/lib/orders/bulkOrders";
import { listAdminOrders } from "@/lib/queries/adminOrders";
import { getProfitSummary } from "@/lib/queries/adminReports";

/**
 * الإدارة الجماعية للطلبيات (2026-12-12) — اختبار تكامل على Postgres حقيقي.
 *
 * ما يُثبته: مسار الإلغاء الوحيد (إرجاع المخزون مرة واحدة)، حماية المؤكدة
 * والمرسلة والمسلّمة والراجعة والمرتبطة بالتوصيل، الأرشفة بلا مخزون ولا
 * حالة، عدم التنفيذ المزدوج (نفس المفتاح، ضغطتان متزامنتان، مفتاحان على
 * نفس الطلبيات)، الانقطاع في الوسط، تزامن التأكيد مع الإلغاء، الصلاحيات،
 * والتقارير التي لا تتغيّر بالأرشفة.
 */

const getAdminUserMock = vi.fn();
vi.mock("@/lib/auth/requireAdmin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/requireAdmin")>("@/lib/auth/requireAdmin");
  return { ...actual, getAdminUser: () => getAdminUserMock() };
});
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("@/lib/pixel/sendDeferredPurchase", () => ({ sendDeferredPurchase: vi.fn(async () => ({ sent: false })) }));

const { runBulkOrdersAction, previewBulkOrdersAction, updateOrderStatus, deleteOrder } = await import(
  "@/app/admin/(protected)/orders/actions"
);

const OWNER = { id: "test-owner", email: "owner@local", role: "admin" as const };
const STAFF = { id: "test-staff", email: "staff@local", role: "staff" as const };
const ACTOR = "owner@local";
const SKU = "TEST-FIXTURE-BULK-ORDERS";
const PHONE_PREFIX = "069998";
const QTY = 4;
const START_STOCK = 1000;
let productId: number;
let phoneCounter = 0;
let invoiceId: number | null = null;

async function makeOrder(): Promise<number> {
  phoneCounter += 1;
  const result = await createOrder({
    items: [{ productId, variantId: null, quantity: QTY }],
    customer: {
      fullName: "زبون اختبار جماعي",
      phone: `${PHONE_PREFIX}${String(phoneCounter).padStart(4, "0")}`,
      city: "مراكش",
      address: "عنوان اختبار",
      notes: null,
    },
    idempotencyKey: randomUUID(),
    requestContext: undefined,
  });
  if (!result.ok) throw new Error("fixture order failed: " + JSON.stringify(result.errors));
  const [row] = await sql<{ id: number }[]>`select id from public.orders where public_reference = ${result.publicReference}`;
  return row.id;
}

const stock = async () =>
  (await sql<{ s: number }[]>`select stock_quantity as s from public.products where id = ${productId}`)[0].s;
const order = async (id: number) =>
  (
    await sql<
      {
        status: string;
        archived_at: string | null;
        cancellation_reason: string | null;
        created_at: string;
        confirmed_at: string | null;
        meta_purchase_sent_at: string | null;
        attribution_last: unknown;
      }[]
    >`select status, archived_at, cancellation_reason, created_at, confirmed_at, meta_purchase_sent_at, attribution_last
      from public.orders where id = ${id}`
  )[0];
const restockMoves = async (id: number) =>
  (await sql<{ n: number }[]>`select count(*)::int n from public.stock_movements where order_id = ${id} and reason = 'order_cancelled'`)[0].n;

async function setStatus(id: number, status: string, confirmed = false) {
  await sql`update public.orders set status = ${status}, confirmed_at = ${confirmed ? sql`now()` : null} where id = ${id}`;
}

const req = (action: "cancel" | "archive" | "cancel_archive" | "unarchive", orderIds: number[], extra: object = {}) => ({
  action,
  orderIds,
  requestKey: randomUUID(),
  reason: action === "cancel" || action === "cancel_archive" ? ("not_confirmed" as const) : null,
  note: null,
  ...extra,
});

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const [product] = await sql<{ id: number }[]>`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment,
      purchase_price, sale_price, stock_quantity, status)
    values (${SKU}, 'test-fixture-bulk-orders', ${category.id}, 'منتج اختبار العمليات الجماعية', 'قطعة', 1, 1,
      100.00, 300.00, ${START_STOCK}, 'published')
    on conflict (sku) do update set stock_quantity = ${START_STOCK}
    returning id`;
  productId = product.id;
});

beforeEach(() => getAdminUserMock.mockResolvedValue(OWNER));

afterAll(async () => {
  await sql`delete from public.order_bulk_actions where actor = ${ACTOR}`;
  if (invoiceId) {
    await sql`delete from public.carrier_parcels where invoice_id = ${invoiceId}`;
    await sql`delete from public.carrier_invoices where id = ${invoiceId}`;
  }
  await sql`drop trigger if exists test_bulk_fail_archive on public.orders`;
  await sql`drop function if exists public.test_bulk_fail_archive()`;
  await sql`delete from public.stock_movements where product_id = ${productId}`;
  await sql`delete from public.orders where customer_phone like ${PHONE_PREFIX + "%"}`;
  await sql`delete from public.products where sku = ${SKU}`;
});

describe("قرار الأهلية (دالة صافية)", () => {
  const base = { confirmed_at: null, archived_at: null, carrier_linked: false };
  test.each([
    ["new", "cancel", { plan: "cancel" }],
    ["needs_review", "cancel_archive", { plan: "cancel_archive" }],
    ["contacted", "cancel", { plan: "cancel" }],
    ["confirmed", "cancel", { skip: "confirmed" }],
    ["preparing", "cancel_archive", { skip: "confirmed" }],
    ["shipped", "cancel", { skip: "confirmed" }],
    ["delivered", "cancel_archive", { skip: "confirmed" }],
    ["returned", "cancel_archive", { skip: "returned" }],
    ["returned", "archive", { skip: "returned" }],
    ["cancelled", "cancel", { skip: "already_cancelled" }],
    ["cancelled", "cancel_archive", { plan: "archive" }],
    ["cancelled", "archive", { plan: "archive" }],
    ["new", "archive", { skip: "not_cancelled" }],
    ["new", "unarchive", { skip: "not_archived" }],
  ] as const)("%s + %s", (status, action, expected) => {
    expect(decideBulk({ ...base, status }, action)).toEqual(expected);
  });
  test("سبق تأكيدها، مرتبطة بالتوصيل، مؤرشفة", () => {
    expect(decideBulk({ ...base, status: "new", confirmed_at: "2026-12-01" }, "cancel")).toEqual({ skip: "previously_confirmed" });
    expect(decideBulk({ ...base, status: "new", carrier_linked: true }, "cancel")).toEqual({ skip: "carrier_linked" });
    expect(decideBulk({ ...base, status: "cancelled", archived_at: "x" }, "cancel_archive")).toEqual({ skip: "already_archived" });
    expect(decideBulk({ ...base, status: "cancelled", archived_at: "x" }, "unarchive")).toEqual({ plan: "unarchive" });
  });
});

describe("إلغاء وأرشفة على مجموعة مختلطة الحالات", () => {
  test("ما يُلغى يُرجع مخزونه مرة واحدة، والمحمية لا تُلمس، والإعادة لا تغيّر شيئاً", async () => {
    const s0 = await stock();
    const fresh = await makeOrder();
    const contacted = await makeOrder();
    await setStatus(contacted, "contacted");
    const confirmed = await makeOrder();
    await setStatus(confirmed, "confirmed", true);
    const shipped = await makeOrder();
    await setStatus(shipped, "shipped", true);
    const delivered = await makeOrder();
    await setStatus(delivered, "delivered", true);
    const backToNew = await makeOrder();
    await setStatus(backToNew, "new", true); // سبق تأكيده ثم رجع «جديد»
    const linked = await makeOrder();
    const sha = randomBytes(32).toString("hex");
    const [inv] = await sql<{ id: number }[]>`
      insert into public.carrier_invoices (carrier, invoice_number, file_sha256, parcel_count, total_cod, total_fees, total_net)
      values ('ozonexpress', ${"TEST-BULK-" + sha.slice(0, 8)}, ${sha}, 1, 0, 0, 0) returning id`;
    invoiceId = inv.id;
    await sql`insert into public.carrier_parcels (invoice_id, carrier, line_no, tracking_code, cod_amount, fee, carrier_status, manual_order_id)
      values (${inv.id}, 'ozonexpress', 1, 'TESTBULK1', 0, 0, 'other', ${linked})`;
    const preCancelled = await makeOrder();
    const r0 = await runBulkOrders(req("cancel", [preCancelled]), ACTOR);
    expect(r0.ok).toBe(true);
    const afterStock = s0 - 8 * QTY + QTY; // 8 طلبيات حجزت، وواحدة أُلغيت مسبقاً
    expect(await stock()).toBe(afterStock);
    const returned = await makeOrder();
    await sql`update public.orders set status = 'returned', cancellation_reason = 'invalid_order' where id = ${returned}`;
    const createdBefore = await order(fresh);

    const ids = [fresh, contacted, confirmed, shipped, delivered, backToNew, linked, preCancelled, returned, 999999999];
    const request = req("cancel_archive", ids.slice(0, 10));
    // الدفعة الواحدة ≤ 25 — هنا 10.
    const result = await runBulkOrders(request, ACTOR);
    if (!result.ok) throw new Error(result.error);
    const by = new Map(result.outcomes.map((o) => [o.orderId, o]));

    expect(by.get(fresh)).toMatchObject({ result: "done", did: "cancelled_archived" });
    expect(by.get(contacted)).toMatchObject({ result: "done", did: "cancelled_archived" });
    expect(by.get(preCancelled)).toMatchObject({ result: "done", did: "archived" });
    expect(by.get(confirmed)).toMatchObject({ result: "skipped", reason: "confirmed" });
    expect(by.get(shipped)).toMatchObject({ result: "skipped", reason: "confirmed" });
    expect(by.get(delivered)).toMatchObject({ result: "skipped", reason: "confirmed" });
    expect(by.get(backToNew)).toMatchObject({ result: "skipped", reason: "previously_confirmed" });
    expect(by.get(linked)).toMatchObject({ result: "skipped", reason: "carrier_linked" });
    expect(by.get(returned)).toMatchObject({ result: "skipped", reason: "returned" });
    expect(by.get(999999999)).toMatchObject({ result: "skipped", reason: "not_found" });

    // المخزون: الراجعة حجزت 4 (حالتها وُضعت مباشرة بلا إرجاع)، ثم طلبيتان
    // أُلغيتا الآن (2 × 4)، والملغاة مسبقاً لم تُرجَع ثانية.
    expect(await stock()).toBe(afterStock - QTY + 2 * QTY);
    expect(await restockMoves(fresh)).toBe(1);
    expect(await restockMoves(preCancelled)).toBe(1);
    // المحمية كما هي حرفياً.
    for (const id of [confirmed, shipped, delivered, backToNew, linked]) {
      expect((await order(id)).archived_at).toBeNull();
      expect(await restockMoves(id)).toBe(0);
    }
    expect((await order(confirmed)).status).toBe("confirmed");
    expect((await order(returned)).status).toBe("returned");
    // التواريخ والإسناد وحالة Meta لا تتغيّر.
    const after = await order(fresh);
    expect(after.status).toBe("cancelled");
    expect(after.archived_at).not.toBeNull();
    expect(after.cancellation_reason).toBe("not_confirmed");
    expect(after.created_at).toEqual(createdBefore.created_at);
    expect(after.confirmed_at).toBeNull();
    expect(after.meta_purchase_sent_at).toEqual(createdBefore.meta_purchase_sent_at);
    expect(after.attribution_last).toEqual(createdBefore.attribution_last);

    // سجل العمليات.
    const [log] = await sql<{ state: string; outcomes: unknown[] }[]>`
      select state, outcomes from public.order_bulk_actions where request_key = ${request.requestKey}`;
    expect(log.state).toBe("done");
    expect(log.outcomes).toHaveLength(10);
    const history = await sql<{ note: string }[]>`select note from public.order_status_history where order_id = ${fresh} order by id`;
    expect(history.some((h) => /أرشفة الطلبية/.test(h.note))).toBe(true);

    // إعادة نفس الطلب (نفس المفتاح) → النتيجة المحفوظة، بلا أي تنفيذ.
    const stockBefore = await stock();
    const replay = await runBulkOrders(request, ACTOR);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    // مفتاح جديد على نفس الطلبيات → كلها مستثناة الآن.
    const again = await runBulkOrders(req("cancel_archive", ids.slice(0, 9)), ACTOR);
    if (!again.ok) throw new Error(again.error);
    expect(again.outcomes.every((o) => o.result === "skipped")).toBe(true);
    expect(await stock()).toBe(stockBefore);
  });
});

describe("عدم التنفيذ المزدوج والتزامن", () => {
  test("ضغطتان متزامنتان بنفس المفتاح: تنفيذ واحد، والمخزون يُرجَع مرة واحدة", async () => {
    const a = await makeOrder();
    const b = await makeOrder();
    const s0 = await stock();
    const request = req("cancel_archive", [a, b]);
    const [r1, r2] = await Promise.all([runBulkOrders(request, ACTOR), runBulkOrders(request, ACTOR)]);
    const executed = [r1, r2].filter((r) => r.ok && !r.replayed);
    expect(executed).toHaveLength(1);
    expect(await stock()).toBe(s0 + 2 * QTY);
    expect(await restockMoves(a)).toBe(1);
  });

  test("عمليتان بمفتاحين مختلفين على نفس الطلبيات في نفس اللحظة: قفل الصف يمنع الإرجاع المزدوج", async () => {
    const a = await makeOrder();
    const b = await makeOrder();
    const s0 = await stock();
    await Promise.all([runBulkOrders(req("cancel", [a, b]), ACTOR), runBulkOrders(req("cancel", [b, a]), ACTOR)]);
    expect(await stock()).toBe(s0 + 2 * QTY);
    expect(await restockMoves(a)).toBe(1);
    expect(await restockMoves(b)).toBe(1);
  });

  test("تأكيد يمسك الطلبية أثناء الإلغاء الجماعي: الإلغاء ينتظر ثم يستثنيها", async () => {
    const a = await makeOrder();
    const s0 = await stock();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const confirm = sql.begin(async (trx) => {
      await trx`select id from public.orders where id = ${a} for update`;
      await trx`update public.orders set status = 'confirmed', confirmed_at = now() where id = ${a}`;
      locked();
      await held;
    });
    await isLocked;
    const bulk = runBulkOrders(req("cancel_archive", [a]), ACTOR);
    await new Promise((r) => setTimeout(r, 150));
    release();
    await confirm;
    const result = await bulk;
    expect(result.ok && result.outcomes[0]).toMatchObject({ result: "skipped", reason: "confirmed" });
    expect((await order(a)).status).toBe("confirmed");
    expect(await stock()).toBe(s0);
  });

  test("إلغاء جماعي ثم محاولة تأكيد نفس الطلبية: القاعدة ترفض التأكيد، والمخزون لا يُخصم مرتين", async () => {
    const a = await makeOrder();
    const s0 = await stock();
    const r = await runBulkOrders(req("cancel_archive", [a]), ACTOR);
    expect(r.ok).toBe(true);
    const fd = new FormData();
    fd.set("orderId", String(a));
    fd.set("status", "confirmed");
    await expect(updateOrderStatus({ error: null }, fd)).rejects.toThrow();
    const after = await order(a);
    expect(after.status).toBe("cancelled");
    expect(after.archived_at).not.toBeNull();
    expect(await stock()).toBe(s0 + QTY);
  });
});

describe("الانقطاع أثناء التنفيذ", () => {
  test("فشل طلبية في الوسط لا يُسقط الباقي ولا يترك نصف عمل", async () => {
    const [a, b, c] = [await makeOrder(), await makeOrder(), await makeOrder()];
    const s0 = await stock();
    const result = await runBulkOrders(req("cancel_archive", [a, b, c]), ACTOR, {
      beforeEach: (id) => {
        if (id === b) throw new Error("ECONNRESET");
      },
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.outcomes.map((o) => o.result)).toEqual(["done", "failed", "done"]);
    expect((await order(b)).status).toBe("new");
    expect(await stock()).toBe(s0 + 2 * QTY);
  });

  test("«إلغاء وأرشفة» ذرّي: فشل الأرشفة يُرجع الإلغاء وإرجاع المخزون معاً", async () => {
    const a = await makeOrder();
    const s0 = await stock();
    await sql.unsafe(`
      create or replace function public.test_bulk_fail_archive() returns trigger language plpgsql as $$
      begin
        if new.archived_at is not null and old.archived_at is null and new.id = ${a} then
          raise exception 'simulated archive failure';
        end if;
        return new;
      end $$;
      create trigger test_bulk_fail_archive before update on public.orders
        for each row execute function public.test_bulk_fail_archive();
    `);
    try {
      const result = await runBulkOrders(req("cancel_archive", [a]), ACTOR);
      expect(result.ok && result.outcomes[0].result).toBe("failed");
    } finally {
      await sql`drop trigger if exists test_bulk_fail_archive on public.orders`;
    }
    const after = await order(a);
    expect(after.status).toBe("new");
    expect(after.archived_at).toBeNull();
    expect(await stock()).toBe(s0);
    expect(await restockMoves(a)).toBe(0);
  });
});

describe("الأرشفة والإخراج من الأرشيف", () => {
  test("الأرشفة لا تلمس المخزون ولا الحالة؛ الإخراج يعيدها إلى القائمة وتبقى ملغاة", async () => {
    const a = await makeOrder();
    await runBulkOrders(req("cancel", [a]), ACTOR);
    const s0 = await stock();
    const arch = await runBulkOrders(req("archive", [a]), ACTOR);
    expect(arch.ok && arch.outcomes[0]).toMatchObject({ result: "done", did: "archived" });
    expect(await stock()).toBe(s0);
    expect((await listAdminOrders({ query: PHONE_PREFIX })).some((o) => o.id === a)).toBe(false);
    expect((await listAdminOrders({ archived: true, query: PHONE_PREFIX })).some((o) => o.id === a)).toBe(true);

    const un = await runBulkOrders(req("unarchive", [a]), ACTOR);
    expect(un.ok && un.outcomes[0]).toMatchObject({ result: "done", did: "unarchived" });
    const after = await order(a);
    expect(after.status).toBe("cancelled");
    expect(after.archived_at).toBeNull();
    expect(await stock()).toBe(s0);
    expect((await listAdminOrders({ query: PHONE_PREFIX })).some((o) => o.id === a)).toBe(true);
  });

  test("القاعدة نفسها ترفض أرشفة غير الملغاة وتغيير حالة المؤرشفة", async () => {
    const a = await makeOrder();
    await expect(sql`update public.orders set archived_at = now() where id = ${a}`).rejects.toThrow(/orders_archived_requires_cancelled/);
    await runBulkOrders(req("cancel_archive", [a]), ACTOR);
    await expect(sql`update public.orders set status = 'new', cancellation_reason = null where id = ${a}`).rejects.toThrow(
      /orders_archived_requires_cancelled/
    );
  });
});

describe("الفلاتر", () => {
  test("غير مؤكدة منذ أكثر من X ساعة: تشمل القديمة غير المؤكدة فقط، ولا تلغي شيئاً", async () => {
    const old = await makeOrder();
    const recent = await makeOrder();
    const oldConfirmed = await makeOrder();
    await sql`update public.orders set created_at = now() - interval '4 days' where id in (${old}, ${oldConfirmed})`;
    await setStatus(oldConfirmed, "confirmed", true);
    const list = await listAdminOrders({ unconfirmedOlderThanHours: 72, query: PHONE_PREFIX });
    const ids = list.map((o) => o.id);
    expect(ids).toContain(old);
    expect(ids).not.toContain(recent);
    expect(ids).not.toContain(oldConfirmed);
    expect((await order(old)).status).toBe("new");
    const all = await listAdminOrders({ status: "unconfirmed", query: PHONE_PREFIX });
    expect(all.map((o) => o.id)).toEqual(expect.arrayContaining([old, recent]));
    expect(all.map((o) => o.id)).not.toContain(oldConfirmed);
  });
});

describe("الصلاحيات والتحقق", () => {
  test("الإجراءات الجماعية للمالك فقط — على الخادم", async () => {
    const a = await makeOrder();
    getAdminUserMock.mockResolvedValue(STAFF);
    expect(await runBulkOrdersAction(req("cancel_archive", [a]))).toMatchObject({ ok: false });
    expect(await previewBulkOrdersAction([a], "cancel")).toMatchObject({ ok: false });
    getAdminUserMock.mockResolvedValue(null);
    expect(await runBulkOrdersAction(req("cancel_archive", [a]))).toMatchObject({ ok: false });
    expect((await order(a)).status).toBe("new");

    getAdminUserMock.mockResolvedValue(OWNER);
    const preview = await previewBulkOrdersAction([a], "cancel_archive");
    expect(preview).toMatchObject({ ok: true, preview: { total: 1, eligible: 1 } });
    const ok = await runBulkOrdersAction(req("cancel_archive", [a]));
    expect(ok.ok).toBe(true);
  });

  test("سبب الإلغاء إلزامي، و«سبب آخر» يحتاج ملاحظة، والسبب الجديد مقبول", async () => {
    const a = await makeOrder();
    expect(await runBulkOrders({ ...req("cancel", [a]), reason: null }, ACTOR)).toMatchObject({ ok: false });
    expect(await runBulkOrders({ ...req("cancel", [a]), reason: "other" }, ACTOR)).toMatchObject({ ok: false });
    expect(await runBulkOrders({ ...req("cancel", [a]), requestKey: "x" }, ACTOR)).toMatchObject({ ok: false });
    expect(await runBulkOrders(req("cancel", Array.from({ length: 26 }, (_, i) => i + 1)), ACTOR)).toMatchObject({ ok: false });
    const r = await runBulkOrders({ ...req("cancel", [a]), reason: "wholesale_minimum_not_met" }, ACTOR);
    expect(r.ok).toBe(true);
    expect((await order(a)).cancellation_reason).toBe("wholesale_minimum_not_met");
  });

  test("الحذف النهائي معطَّل على الخادم حتى للمالك", async () => {
    const a = await makeOrder();
    await runBulkOrders(req("cancel", [a]), ACTOR);
    const res = await deleteOrder(a, "سبب حذف طويل بما يكفي");
    expect(res.error).toMatch(/معطَّل/);
    expect(await order(a)).toBeTruthy();
  });
});

describe("التقارير لا تتغيّر بالأرشفة", () => {
  test("ملخّص الأرباح مطابق قبل الأرشفة وبعدها", async () => {
    const a = await makeOrder();
    await runBulkOrders(req("cancel", [a]), ACTOR);
    const before = await getProfitSummary();
    await runBulkOrders(req("archive", [a]), ACTOR);
    expect(await getProfitSummary()).toEqual(before);
  });
});
