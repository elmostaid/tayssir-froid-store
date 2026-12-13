import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";

/**
 * اختبار تكامل على قاعدة Postgres المحلية (setup-test-db.sh) — لا علاقة
 * له بالإنتاج. يتحقق من: مطابقة المجاميع مع لوحة التقارير، توحيد الزبون،
 * الصلاحيات في الخادم، أن الكتابات التجارية لا تلمس الطلبيات والعناوين
 * والمخزون، «أعد الطلبية» بلا حفظ، وتجربة الحد الأدنى على الموقع وحده.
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

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "integration-test-secret";

const { createOrder } = await import("@/lib/orders/createOrder");
const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { getProfitSummary } = await import("@/lib/queries/adminReports");
const { loadOrderFacts, loadLineFacts, loadCrmRules } = await import("@/lib/crm/data");
const { buildCustomers } = await import("@/lib/crm/customers");
const { buildGeoReport } = await import("@/lib/geo/geoReport");
const { customerToken } = await import("@/lib/crm/customerToken");
const { draftFromPreviousOrder } = await import("@/lib/orders/reorderDraft");
const crmActions = await import("@/app/admin/(protected)/customers/actions");
const geoActions = await import("@/app/admin/(protected)/geography/actions");
const expenseActions = await import("@/app/admin/(protected)/expenses/actions");
const settingsActions = await import("@/app/admin/(protected)/settings/actions");

const OWNER = { id: "crm-owner", email: "owner@local", role: "admin" as const };
const STAFF = { id: "crm-staff", email: "staff@local", role: "staff" as const };
const tail = String(Math.floor(Math.random() * 9000) + 1000);
const PHONE_LOCAL = `06777${tail}1`;
const PHONE_INTL = `+2126777${tail}1`;
const KEY = `06777${tail}1`;
// أرقام منفصلة لاختبارات الحد الأدنى: حدّ التكرار في createOrder يعمل لكل رقم.
const trialPhone = (n: number) => `06778${tail}${n}`;
const SKU_A = `TEST-CRM-A-${tail}`;
const SKU_B = `TEST-CRM-B-${tail}`;
let productA = 0;
let productB = 0;
const createdOrderIds: number[] = [];

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

async function webOrder(phone: string, qty: number, city = "تطوان") {
  const r = await createOrder({
    items: [{ productId: productA, variantId: null, quantity: qty }],
    customer: { fullName: `زبون اختبار ${tail}`, phone, city, address: "عنوان", notes: null },
    idempotencyKey: randomUUID(),
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const [row] = await sql<{ id: number }[]>`select id from public.orders where public_reference = ${r.publicReference}`;
  createdOrderIds.push(Number(row.id));
  return Number(row.id);
}

async function setTrial(value: object | null) {
  if (value === null) await sql`delete from public.settings where key = 'web_min_order_trial'`;
  else
    await sql`
      insert into public.settings (key, value) values ('web_min_order_trial', ${sql.json(value as never)})
      on conflict (key) do update set value = excluded.value
    `;
}

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const insert = async (sku: string, price: number, status: string) => {
    const [p] = await sql<{ id: number }[]>`
      insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment, purchase_price, sale_price, stock_quantity, status)
      values (${sku}, ${sku.toLowerCase()}, ${category.id}, ${"منتج " + sku}, 'قطعة', 1, 1, 50.00, ${price}, 500, ${status})
      returning id
    `;
    return Number(p.id);
  };
  productA = await insert(SKU_A, 100, "published");
  productB = await insert(SKU_B, 80, "published");
  await setTrial(null);
});

afterAll(async () => {
  await sql`delete from public.customer_contacts where phone_key = ${KEY}`;
  await sql`delete from public.customer_profiles where phone_key = ${KEY}`;
  await sql`delete from public.place_aliases where raw_key like ${"%اختبار" + tail + "%"}`;
  await sql`delete from public.expense_month_closures where month = '2026-11-01'`;
  if (createdOrderIds.length) await sql`delete from public.orders where id = any(${createdOrderIds})`;
  await sql`delete from public.orders where customer_phone in (${PHONE_LOCAL}, ${PHONE_INTL}) or customer_phone like ${`06778${tail}%`}`;
  await sql`delete from public.products where sku in (${SKU_A}, ${SKU_B})`;
  await setTrial({ enabled: false, amountMad: 200, startedOn: null, endsOn: null });
});

beforeEach(() => getAdminUserMock.mockReset());

describe("المطابقة مع لوحة التقارير الحالية", () => {
  test("الزبائن والمناطق يعطون نفس المبيعات والربح الخام وعدد المسلّمة", async () => {
    const a = await webOrder(PHONE_LOCAL, 3);
    const b = await webOrder(PHONE_INTL, 2, "Tanger");
    await sql`update public.orders set status = 'delivered' where id in (${a}, ${b})`;

    const [orders, lines, rules] = [await loadOrderFacts(), await loadLineFacts(), await loadCrmRules()];
    const summary = await getProfitSummary();
    const built = buildCustomers({ orders, lines, rules, today: "2026-12-13" });
    const cents = (v: string) => Math.round(Number(v) * 100);

    const delivered = orders.filter((o) => o.status === "delivered");
    const invalidDelivered = built.invalidPhoneOrders.filter((o) => o.status === "delivered");
    const customersSales = built.customers.reduce((s, c) => s + c.salesCents, 0) + invalidDelivered.reduce((s, o) => s + o.itemsCents, 0);
    const customersProfit =
      built.customers.reduce((s, c) => s + c.grossProfitCents, 0) +
      invalidDelivered.reduce((s, o) => s + o.itemsCents - o.cogsCents, 0);
    expect(delivered.length).toBe(summary.deliveredOrdersCount);
    expect(customersSales).toBe(cents(summary.deliveredRevenueMad));
    expect(customersProfit).toBe(cents(summary.grossProfitMad));

    const geo = buildGeoReport({ orders, lines, customersByKey: built.byKey, aliases: new Map(), filters: { range: { from: null, to: null } } });
    expect(geo.total.metrics.salesCents).toBe(cents(summary.deliveredRevenueMad));
    expect(geo.total.metrics.grossProfitCents).toBe(cents(summary.grossProfitMad));
    expect(geo.regions.reduce((s, r) => s + r.metrics.salesCents, 0)).toBe(geo.total.metrics.salesCents);

    // 0677… و+212677… زبون واحد بطلبيتين مسلّمتين
    const c = built.byKey.get(KEY)!;
    expect(c.delivered).toBe(2);
    expect(c.salesCents).toBe(50_000);
  });
});

describe("الصلاحيات في الخادم", () => {
  test("العامل ومن لا جلسة له يُرفضان في كل إجراء تجاري", async () => {
    const token = customerToken(KEY);
    for (const user of [STAFF, null]) {
      getAdminUserMock.mockResolvedValue(user);
      const results = await Promise.all([
        crmActions.saveCustomerProfileAction({ error: null }, form({ customer: token, notes: "x" })),
        crmActions.logContactAction({ error: null }, form({ customer: token, channel: "call", outcome: "no_answer" })),
        crmActions.snoozeOpportunityAction({ error: null }, form({ customer: token, days: "7" })),
        crmActions.setOpportunityStateAction({ error: null }, form({ customer: token, kind: "close" })),
        crmActions.saveCrmRulesAction({ error: null }, form({ inactiveDays: "10" })),
        geoActions.decidePlaceAction({ error: null }, form({ raw: "x", choice: "__unknown" })),
        expenseActions.setExpenseMonthClosedAction({ error: null }, form({ month: "2026-11", close: "1" })),
        settingsActions.saveWebMinOrderTrialAction({ error: null }, form({ enabled: "on", amountMad: "200" })),
      ]);
      for (const r of results) expect(r.error).toBeTruthy();
    }
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from public.customer_contacts where phone_key = ${KEY}`;
    expect(n.n).toBe(0);
  });

  test("رمز زبون مزوّر يُرفض حتى من صاحب الحساب", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const r = await crmActions.logContactAction({ error: null }, form({ customer: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", channel: "call", outcome: "no_answer" }));
    expect(r.error).toBeTruthy();
  });
});

describe("الكتابات التجارية لا تلمس الطلبيات", () => {
  test("ملف، تواصل، تأجيل، إغلاق، قرار مدينة — والطلبيات والعناوين والمخزون كما هي", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const before = await sql`select id, status, customer_city, customer_phone, customer_name, items_subtotal, updated_at from public.orders where id = any(${createdOrderIds}) order by id`;
    const [stockBefore] = await sql<{ stock_quantity: number }[]>`select stock_quantity from public.products where id = ${productA}`;
    const token = customerToken(KEY);

    expect((await crmActions.saveCustomerProfileAction({ error: null }, form({ customer: token, customerType: "technician", vip: "yes", notes: "ملاحظة داخلية", doNotContact: "" }))).error).toBeNull();
    expect((await crmActions.logContactAction({ error: null }, form({ customer: token, channel: "whatsapp", outcome: "interested", followUpPreset: "7", note: "يتصل الأسبوع المقبل" }))).error).toBeNull();
    expect((await crmActions.snoozeOpportunityAction({ error: null }, form({ customer: token, days: "14" }))).error).toBeNull();
    expect((await crmActions.setOpportunityStateAction({ error: null }, form({ customer: token, kind: "close" }))).error).toBeNull();
    expect((await geoActions.decidePlaceAction({ error: null }, form({ raw: `قرية اختبار${tail}`, choice: "chtouka.massa" }))).error).toBeNull();
    expect((await geoActions.decidePlaceAction({ error: null }, form({ raw: `قرية اختبار${tail}`, choice: "not-a-place" }))).error).toBeTruthy();

    const after = await sql`select id, status, customer_city, customer_phone, customer_name, items_subtotal, updated_at from public.orders where id = any(${createdOrderIds}) order by id`;
    const [stockAfter] = await sql<{ stock_quantity: number }[]>`select stock_quantity from public.products where id = ${productA}`;
    expect(after).toEqual(before);
    expect(stockAfter.stock_quantity).toBe(stockBefore.stock_quantity);

    const [profile] = await sql`select customer_type, vip_override, notes, updated_by from public.customer_profiles where phone_key = ${KEY}`;
    expect(profile).toMatchObject({ customer_type: "technician", vip_override: true, notes: "ملاحظة داخلية", updated_by: OWNER.email });
    const kinds = await sql<{ kind: string }[]>`select kind from public.customer_contacts where phone_key = ${KEY} order by id`;
    expect(kinds.map((k) => k.kind)).toEqual(["contact", "snooze", "close"]);
  });

  test("ملف لزبون بلا أي طلبية يُرفض", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const r = await crmActions.saveCustomerProfileAction({ error: null }, form({ customer: customerToken("0500000001"), customerType: "shop" }));
    expect(r.error).toBe("لا توجد طلبيات لهذا الزبون.");
  });

  test("تاريخ متابعة في الماضي يُرفض", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const r = await crmActions.logContactAction({ error: null }, form({ customer: customerToken(KEY), channel: "call", outcome: "no_answer", nextFollowUpOn: "2020-01-01" }));
    expect(r.error).toBeTruthy();
  });
});

describe("«أعد الطلبية»", () => {
  test("الأثمنة الحالية، تنبيهات الفروق، استبعاد غير المنشور — بلا أي طلبية ولا حركة مخزون", async () => {
    const r = await createOrder({
      items: [
        { productId: productA, variantId: null, quantity: 2 },
        { productId: productB, variantId: null, quantity: 1 },
      ],
      customer: { fullName: `زبون اختبار ${tail}`, phone: PHONE_LOCAL, city: "تطوان", address: "عنوان", notes: null },
      idempotencyKey: randomUUID(),
    });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const [row] = await sql<{ id: number }[]>`select id from public.orders where public_reference = ${r.publicReference}`;
    const orderId = Number(row.id);
    createdOrderIds.push(orderId);

    await sql`update public.products set sale_price = 120 where id = ${productA}`;
    await sql`update public.products set status = 'draft' where id = ${productB}`;
    const [{ n: ordersBefore }] = await sql<{ n: number }[]>`select count(*)::int as n from public.orders`;
    const [{ n: movesBefore }] = await sql<{ n: number }[]>`select count(*)::int as n from public.stock_movements`;

    // لا شبكة إطلاقاً أثناء المسودّة: لا CAPI، لا GA4، لا Purchase.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const [{ n: purchasesBefore }] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.orders where meta_purchase_sent_at is not null
    `;
    const draft = await draftFromPreviousOrder(orderId);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    const [{ n: purchasesAfter }] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.orders where meta_purchase_sent_at is not null
    `;
    expect(purchasesAfter).toBe(purchasesBefore);
    expect(draft).not.toBeNull();
    expect(draft!.draft.items).toHaveLength(1);
    expect(draft!.draft.items[0]).toMatchObject({ productId: productA, quantity: 2, unitPrice: 120 });
    expect(draft!.draft.phone).toBe(PHONE_LOCAL);
    expect(draft!.warnings.map((w) => w.message).join("\n")).toMatch(/الثمن تغيّر من 100 إلى 120/);
    expect(draft!.warnings.map((w) => w.message).join("\n")).toMatch(/غير منشور/);

    const [{ n: ordersAfter }] = await sql<{ n: number }[]>`select count(*)::int as n from public.orders`;
    const [{ n: movesAfter }] = await sql<{ n: number }[]>`select count(*)::int as n from public.stock_movements`;
    expect(ordersAfter).toBe(ordersBefore);
    expect(movesAfter).toBe(movesBefore);
    expect(await draftFromPreviousOrder(999_999_999)).toBeNull();

    await sql`update public.products set sale_price = 100, status = 'published' where id in (${productA}, ${productB})`;
  });
});

describe("تجربة الحد الأدنى لطلبيات الموقع", () => {
  test("مطفأة افتراضياً: طلبية صغيرة تمرّ", async () => {
    await setTrial({ enabled: false, amountMad: 200, startedOn: null, endsOn: null });
    await expect(webOrder(trialPhone(1), 1)).resolves.toBeGreaterThan(0);
  });

  test("مفعّلة: طلبية الموقع تحت الحد تُرفض، وفوقه تمرّ، واليدوية/واتساب معفاة", async () => {
    await setTrial({ enabled: true, amountMad: 200, startedOn: "2020-01-01", endsOn: "2099-12-31" });
    const small = await createOrder({
      items: [{ productId: productA, variantId: null, quantity: 1 }],
      customer: { fullName: "زبون", phone: trialPhone(2), city: "تطوان", address: "", notes: null },
      idempotencyKey: randomUUID(),
    });
    expect(small.ok).toBe(false);
    if (!small.ok) expect(small.errors[0].message).toMatch(/الحد الأدنى لطلب الموقع 200/);
    await expect(webOrder(trialPhone(3), 2)).resolves.toBeGreaterThan(0);

    const manual = await createManualOrder({
      customer: { fullName: "زبون واتساب", phone: trialPhone(4), city: "تطوان", address: "حي الاختبار" },
      source: "whatsapp",
      items: [{ productId: productA, variantId: null, quantity: 1 }],
      deliveryFee: 0,
      createdByEmail: OWNER.email,
      idempotencyKey: randomUUID(),
    });
    if (!manual.ok) throw new Error(JSON.stringify(manual.errors));
    expect(manual.ok).toBe(true);
    if (manual.ok) {
      const [m] = await sql<{ id: number }[]>`select id from public.orders where order_number = ${manual.orderNumber}`;
      createdOrderIds.push(Number(m.id));
    }
  });

  test("خارج مدتها لا تُطبَّق", async () => {
    await setTrial({ enabled: true, amountMad: 200, startedOn: "2020-01-01", endsOn: "2020-01-28" });
    await expect(webOrder(trialPhone(5), 1)).resolves.toBeGreaterThan(0);
  });

  test("إجراء الحفظ: التشغيل بلا تواريخ = اليوم ولمدة 28 يوماً", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const r = await settingsActions.saveWebMinOrderTrialAction({ error: null }, form({ enabled: "on", amountMad: "200" }));
    expect(r.error).toBeNull();
    const [row] = await sql<{ value: { enabled: boolean; startedOn: string; endsOn: string } }[]>`select value from public.settings where key = 'web_min_order_trial'`;
    expect(row.value.enabled).toBe(true);
    const days = (Date.parse(row.value.endsOn) - Date.parse(row.value.startedOn)) / 86_400_000;
    expect(days).toBe(27);
    await setTrial({ enabled: false, amountMad: 200, startedOn: null, endsOn: null });
  });
});

describe("المصاريف", () => {
  test("التصنيفات الجديدة مقبولة في القاعدة، وإقفال الشهر يعمل ويُلغى", async () => {
    const [e] = await sql<{ id: number }[]>`
      insert into public.operating_expenses (amount_mad, category, description, spent_on, created_by)
      values (99, 'subscriptions', 'اشتراك اختبار', '2026-11-05', 'test') returning id
    `;
    await sql`delete from public.operating_expenses where id = ${e.id}`;
    await expect(sql`insert into public.operating_expenses (amount_mad, category, description) values (1, 'delivery', 'x')`).rejects.toThrow();

    getAdminUserMock.mockResolvedValue(OWNER);
    // بلا أي مصروف أساسي ولا تأكيد: الإقفال مرفوض، فلا يصير الشهر «صافياً» بنسيان مصروف.
    const refused = await expenseActions.setExpenseMonthClosedAction({ error: null }, form({ month: "2026-11", close: "1" }));
    expect(refused.error).toBeTruthy();
    expect((await sql`select 1 from public.expense_month_closures where month = '2026-11-01'`).length).toBe(0);
    // تأكيد ناقص (ثلاثة من أربعة): مرفوض كذلك.
    const partial = form({ month: "2026-11", close: "1" });
    for (const c of ["advertising", "rent", "wages"]) partial.append("confirmEmpty", c);
    expect((await expenseActions.setExpenseMonthClosedAction({ error: null }, partial)).error).toBeTruthy();
    // تأكيد صريح لكل تصنيف فارغ: مقبول، والتأكيد محفوظ مع الإقفال.
    const full = form({ month: "2026-11", close: "1" });
    for (const c of ["advertising", "rent", "wages", "packaging"]) full.append("confirmEmpty", c);
    expect((await expenseActions.setExpenseMonthClosedAction({ error: null }, full)).error).toBeNull();
    const [row] = await sql<{ note: string | null }[]>`select note from public.expense_month_closures where month = '2026-11-01'`;
    expect(row.note).toBe("empty:advertising,rent,wages,packaging");
    expect((await expenseActions.setExpenseMonthClosedAction({ error: null }, form({ month: "2026-11", close: "0" }))).error).toBeNull();
    expect((await sql`select 1 from public.expense_month_closures where month = '2026-11-01'`).length).toBe(0);
    expect((await expenseActions.setExpenseMonthClosedAction({ error: null }, form({ month: "2099-01", close: "1" }))).error).toBeTruthy();
  });
});
