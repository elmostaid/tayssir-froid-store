import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * «أحد المنتجات في سلتك لم يعد متوفراً» — بلا اسم ولا سبب.
 *
 * السبب الحقيقي: البحث واستيراد البون كانا يقرآن كل المنتجات، والحفظ لا يقبل
 * إلا المنشور. القرار التجاري (صاحب المشروع): المنتج «المسودة» يُباع يدوياً
 * من لوحة الإدارة بشرط المخزون، دون أن يُنشر أو يظهر للزبائن؛ المؤرشف يبقى
 * ممنوعاً. هذه الاختبارات تُثبت أن البحث والبون والتحقق والحفظ تطبّق الشرط
 * نفسه، وأن كل مانع يُذكر بالاسم والسبب دفعة واحدة، وأن قواعد المخزون
 * والحجز لم تتغيّر.
 */

vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn() }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { updateOrderLines } = await import("@/lib/orders/updateOrderLines");
const { diagnoseOrderLines } = await import("@/lib/orders/lineIssues");
const { resolveOrderLines, WEBSITE_LINE_RULES } = await import("@/lib/orders/resolveLines");
const { searchProductsForOrder } = await import("@/lib/queries/adminProductSearch");
const { buildOrderDraft, parseOrderJson } = await import("@/lib/orders/importOrder");

const PHONE = "0655000777";
const SKUS = ["LI-OK-001", "LI-DRAFT-001", "LI-ARCH-001", "LI-HIDDENCAT-001", "LI-OOS-001"];
const BULK_PREFIX = "LI-BULK-";
const BULK_COUNT = 40;
const HIDDEN_CATEGORY = "li-hidden-category";
const GONE_ID = 987_654_321;
const ids: Record<string, number> = {};

const stockOf = async (sku: string) =>
  (await sql<{ stock_quantity: number }[]>`select stock_quantity from public.products where sku = ${sku}`)[0]
    .stock_quantity;
const statusOf = async (sku: string) =>
  (await sql<{ status: string }[]>`select status from public.products where sku = ${sku}`)[0].status;
const ordersOfPhone = async () =>
  (await sql<{ n: number }[]>`select count(*)::int as n from public.orders where customer_phone = ${PHONE}`)[0].n;
const line = (productId: number, quantity: number) => ({ productId, variantId: null, quantity });

function input(items: { productId: number; quantity: number }[], key?: string) {
  return {
    customer: { fullName: "زبون تشخيص", phone: PHONE, city: "فاس", address: "حي الأمل", notes: null },
    source: "whatsapp" as const,
    deliveryFee: 0,
    createdByEmail: "owner@local",
    items: items.map((i) => ({ ...i, variantId: null, unitPriceOverride: null })),
    acknowledgeBelowCost: true,
    idempotencyKey: key ?? null,
  };
}

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`
    select id from public.categories where is_active order by id limit 1
  `;
  const [hidden] = await sql<{ id: number }[]>`
    insert into public.categories (slug, name_ar, is_active) values (${HIDDEN_CATEGORY}, 'تصنيف معطَّل للاختبار', false)
    on conflict (slug) do update set is_active = false returning id
  `;
  await sql`
    insert into public.products (
      sku, slug, category_id, name_ar, unit_label,
      min_order_qty, qty_increment, purchase_price, sale_price, stock_quantity, status
    ) values
    ('LI-OK-001', 'li-ok-001', ${category.id}, 'قطعة سليمة', 'قطعة', 1, 1, 10, 20, 10, 'published'),
    ('LI-DRAFT-001', 'li-draft-001', ${category.id}, 'راس صفارة تجريبي', 'قطعة', 1, 1, 10, 30, 8, 'draft'),
    ('LI-ARCH-001', 'li-arch-001', ${category.id}, 'قطعة مؤرشفة', 'قطعة', 1, 1, 10, 20, 50, 'archived'),
    ('LI-HIDDENCAT-001', 'li-hiddencat-001', ${hidden.id}, 'قطعة في تصنيف مخفي', 'قطعة', 1, 1, 10, 20, 50, 'draft'),
    ('LI-OOS-001', 'li-oos-001', ${category.id}, 'قطعة موقوفة على الموقع', 'قطعة', 1, 1, 10, 20, 30, 'out_of_stock')
    on conflict (sku) do nothing
  `;
  // طلبية كبيرة: 40 منتجاً منشوراً بمخزون 100 لكل واحد.
  await sql`
    insert into public.products (
      sku, slug, category_id, name_ar, unit_label,
      min_order_qty, qty_increment, purchase_price, sale_price, stock_quantity, status
    )
    select ${BULK_PREFIX} || lpad(g::text, 3, '0'), lower(${BULK_PREFIX}) || g, ${category.id},
           'منتج الطلبية الكبيرة ' || g, 'قطعة', 1, 1, 5, 9, 100, 'published'
    from generate_series(1, ${BULK_COUNT}) g
    on conflict (sku) do nothing
  `;
  const rows = await sql<{ id: number; sku: string }[]>`
    select id, sku from public.products where sku = any(${SKUS}) or sku like ${BULK_PREFIX + "%"}
  `;
  for (const r of rows) ids[r.sku] = Number(r.id);
});

afterAll(async () => {
  await sql`delete from public.orders where customer_phone = ${PHONE}`;
  await sql`delete from public.products where sku = any(${SKUS}) or sku like ${BULK_PREFIX + "%"}`;
  await sql`delete from public.categories where slug = ${HIDDEN_CATEGORY}`;
});

describe("الشرط الواحد: المسودة تُباع يدوياً بالمخزون، والمؤرشف لا", () => {
  test("التشخيص: المؤرشف والتصنيف المخفي والمحذوف موانع بالاسم والسبب؛ المسودة بمخزون ليست مانعاً", async () => {
    const issues = await diagnoseOrderLines(
      [
        line(ids["LI-OK-001"], 2),
        line(ids["LI-DRAFT-001"], 3),
        line(ids["LI-ARCH-001"], 1),
        line(ids["LI-HIDDENCAT-001"], 1),
        line(GONE_ID, 1),
        line(ids["LI-OOS-001"], 5),
      ],
      { checkStock: true }
    );
    expect(issues.map((i) => i.reason).sort()).toEqual(["archived", "category_inactive", "deleted"]);
    const archived = issues.find((i) => i.reason === "archived")!;
    expect(archived).toMatchObject({ sku: "LI-ARCH-001", name: "قطعة مؤرشفة" });
    expect(archived.message).toContain("مؤرشف");
    // مسودة في تصنيف معطَّل: التصنيف يحسم (مخفي معه).
    expect(issues.find((i) => i.reason === "category_inactive")!.message).toContain("تصنيف معطَّل للاختبار");
    expect(issues.some((i) => i.productId === ids["LI-DRAFT-001"])).toBe(false);
  });

  test("المسودة بلا مخزون كافٍ: مانعٌ يذكر المتوفر — في الإنشاء وفي التعديل معاً", async () => {
    for (const checkStock of [true, false]) {
      const issues = await diagnoseOrderLines([line(ids["LI-DRAFT-001"], 9)], { checkStock });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ reason: "insufficient_stock", available: 8 });
      expect(issues[0].message).toContain("غير منشور على الموقع");
    }
    // في التعديل: المنتج العادي الناقص لا يمنع (يُحفظ «غير متوفر» كما كان).
    expect(await diagnoseOrderLines([line(ids["LI-OK-001"], 99)], { checkStock: false })).toEqual([]);
  });

  test("الموقع لم يتغيّر: المسودة غير مرئية ولا تُطلب منه", async () => {
    const visible = await sql`select 1 from public.catalog_products where id = ${ids["LI-DRAFT-001"]}`;
    expect(visible).toHaveLength(0);
    const website = await resolveOrderLines([line(ids["LI-DRAFT-001"], 1)], WEBSITE_LINE_RULES);
    expect(website.lines).toHaveLength(0);
    expect(website.errors).toHaveLength(1);
  });

  test("البحث يطبّق الشرط نفسه: المسودة معلومة لا مانع، المؤرشف والمخفي موانع", async () => {
    const results = await searchProductsForOrder("LI-");
    const of = (sku: string) => results.find((r) => r.sku === sku)!;
    expect(of("LI-DRAFT-001")).toMatchObject({ blockedReason: null, isDraft: true });
    expect(of("LI-OK-001")).toMatchObject({ blockedReason: null, isDraft: false });
    expect(of("LI-OOS-001").blockedReason).toBeNull();
    expect(of("LI-ARCH-001").blockedReason).toBe("archived");
    expect(of("LI-HIDDENCAT-001").blockedReason).toBe("category_inactive");
  });
});

describe("الحفظ", () => {
  test("موانع متعدّدة: كل خطأ يحمل تشخيصه، ولا طلب ولا حركة مخزون", async () => {
    const before = { ok: await stockOf("LI-OK-001"), draft: await stockOf("LI-DRAFT-001") };
    const result = await createManualOrder(
      input([
        { productId: ids["LI-OK-001"], quantity: 20 }, // يتجاوز المخزون (10)
        { productId: ids["LI-ARCH-001"], quantity: 2 },
        { productId: GONE_ID, quantity: 1 },
        { productId: ids["LI-DRAFT-001"], quantity: 2 }, // مقبول
      ])
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.issue?.reason).sort()).toEqual(["archived", "deleted", "insufficient_stock"]);
    expect(result.errors[0].message).toMatch(/3 منتجات تمنع حفظ الطلب/);
    expect(await ordersOfPhone()).toBe(0);
    expect(await stockOf("LI-OK-001")).toBe(before.ok);
    expect(await stockOf("LI-DRAFT-001")).toBe(before.draft);
  });

  test("بيع المسودة يدوياً بمخزون كافٍ: يُحفظ ويُحجز المخزون، والمنتج يبقى «مسودة» غير منشور", async () => {
    const before = await stockOf("LI-DRAFT-001");
    const result = await createManualOrder(input([{ productId: ids["LI-DRAFT-001"], quantity: 3 }]));
    expect(result.ok).toBe(true);
    expect(await stockOf("LI-DRAFT-001")).toBe(before - 3);
    expect(await statusOf("LI-DRAFT-001")).toBe("draft");
    const [item] = await sql<{ sku_snapshot: string; quantity: number; line_status: string }[]>`
      select sku_snapshot, quantity, line_status from public.order_items
      where order_id = ${result.ok ? result.orderId : 0}
    `;
    expect(item).toMatchObject({ sku_snapshot: "LI-DRAFT-001", quantity: 3, line_status: "reserved" });
  });

  test("المؤرشف يبقى ممنوعاً ولو بمخزون كبير", async () => {
    const before = await ordersOfPhone();
    const result = await createManualOrder(input([{ productId: ids["LI-ARCH-001"], quantity: 1 }]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0].issue?.reason).toBe("archived");
    expect(await ordersOfPhone()).toBe(before);
  });

  test("تعديل طلب قائم: إضافة مسودة بمخزون كافٍ تُقبل، وتجاوز المتاح (مع المحجوز) يُرفض بالاسم", async () => {
    const created = await createManualOrder(input([{ productId: ids["LI-OK-001"], quantity: 2 }]));
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const draftStock = await stockOf("LI-DRAFT-001"); // 5 بعد بيع 3

    const tooMuch = await updateOrderLines({
      orderId: created.orderId,
      items: [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 2, unitPriceOverride: null },
        { productId: ids["LI-DRAFT-001"], variantId: null, quantity: draftStock + 1, unitPriceOverride: null },
      ],
      deliveryFee: null,
      changedByEmail: "owner@local",
      acknowledgeBelowCost: true,
    });
    expect(tooMuch.ok).toBe(false);
    if (!tooMuch.ok) expect(tooMuch.errors[0].issue).toMatchObject({ reason: "insufficient_stock", sku: "LI-DRAFT-001" });
    expect(await stockOf("LI-DRAFT-001")).toBe(draftStock);

    const fits = await updateOrderLines({
      orderId: created.orderId,
      items: [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 2, unitPriceOverride: null },
        { productId: ids["LI-DRAFT-001"], variantId: null, quantity: draftStock, unitPriceOverride: null },
      ],
      deliveryFee: null,
      changedByEmail: "owner@local",
      acknowledgeBelowCost: true,
    });
    expect(fits.ok).toBe(true);
    expect(await stockOf("LI-DRAFT-001")).toBe(0);
    expect(await statusOf("LI-DRAFT-001")).toBe("draft");

    // نفس السطر بنفس الكمية مرة ثانية: ما يحجزه الطلب أصلاً محسوب ضمن المتاح.
    const again = await updateOrderLines({
      orderId: created.orderId,
      items: [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 2, unitPriceOverride: null },
        { productId: ids["LI-DRAFT-001"], variantId: null, quantity: draftStock, unitPriceOverride: null },
      ],
      deliveryFee: 10,
      changedByEmail: "owner@local",
      acknowledgeBelowCost: true,
    });
    expect(again.ok).toBe(true);
    expect(await stockOf("LI-DRAFT-001")).toBe(0);
  });
});

describe("طلبية كبيرة وتكرار المنتج في عدة أسطر", () => {
  test("40 منتجاً + نفس المنتج في 3 أسطر مجموعها يتجاوز المخزون: مانع واحد بالمجموع، ولا شيء يُكتب", async () => {
    const bulk = Array.from({ length: BULK_COUNT }, (_, i) => ids[`${BULK_PREFIX}${String(i + 1).padStart(3, "0")}`]);
    const okBefore = await stockOf("LI-OK-001");
    const ordersBefore = await ordersOfPhone();
    const items = [
      ...bulk.map((productId) => ({ productId, quantity: 2 })),
      { productId: ids["LI-OK-001"], quantity: 3 },
      { productId: ids["LI-OK-001"], quantity: 3 },
      { productId: ids["LI-OK-001"], quantity: 3 }, // 9 > المتوفر
    ];
    const result = await createManualOrder(input(items));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].issue).toMatchObject({ reason: "insufficient_stock", sku: "LI-OK-001" });
    expect(result.errors[0].issue?.message).toContain("المطلوب 9");
    expect(await ordersOfPhone()).toBe(ordersBefore);
    expect(await stockOf("LI-OK-001")).toBe(okBefore);
  });

  test("نفس الطلبية بمجموع داخل المخزون: تُحفظ كاملة، وكل سطر يحجز كميته", async () => {
    const bulk = Array.from({ length: BULK_COUNT }, (_, i) => ids[`${BULK_PREFIX}${String(i + 1).padStart(3, "0")}`]);
    const okBefore = await stockOf("LI-OK-001");
    const result = await createManualOrder(
      input([
        ...bulk.map((productId) => ({ productId, quantity: 2 })),
        { productId: ids["LI-OK-001"], quantity: 1 },
        { productId: ids["LI-OK-001"], quantity: 2 },
      ])
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await stockOf("LI-OK-001")).toBe(okBefore - 3);
    const [{ n, units }] = await sql<{ n: number; units: number }[]>`
      select count(*)::int as n, sum(quantity)::int as units from public.order_items where order_id = ${result.orderId}
    `;
    expect(n).toBeGreaterThanOrEqual(BULK_COUNT + 1);
    expect(units).toBe(BULK_COUNT * 2 + 3);
    expect(await stockOf(`${BULK_PREFIX}001`)).toBe(98);
  });
});

describe("طلبية من بون", () => {
  const bon = (items: { sku: string; quantity: number; unit_price: number }[]) =>
    JSON.stringify({
      customer_name: "زبون بون",
      phone: PHONE,
      city: "فاس",
      address: "حي البون",
      source: "whatsapp",
      delivery_fee: 0,
      notes: "",
      items,
    });

  test("البون ينبّه بنفس الشرط: المسودة مقبولة (مخفية عن الزبائن)، والمؤرشف لن يُقبل", async () => {
    await sql`update public.products set stock_quantity = 6 where sku = 'LI-DRAFT-001'`;
    const parsed = parseOrderJson(
      bon([
        { sku: "LI-OK-001", quantity: 1, unit_price: 20 },
        { sku: "LI-DRAFT-001", quantity: 2, unit_price: 30 },
        { sku: "LI-ARCH-001", quantity: 1, unit_price: 20 },
      ])
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const draft = await buildOrderDraft(parsed.value);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const text = draft.warnings.map((w) => w.message).join("\n");
    expect(text).toMatch(/راس صفارة تجريبي.*مقبول في الطلب اليدوي/);
    expect(text).toMatch(/قطعة مؤرشفة.*مؤرشف — لن يُقبل/);
  });

  test("بون فيه مسودة ومنتج مكرّر: يُحفظ بعد إزالة المؤرشف، والمخزون يُحجز بالمجموع", async () => {
    const parsed = parseOrderJson(
      bon([
        { sku: "LI-OK-001", quantity: 1, unit_price: 20 },
        { sku: "LI-OK-001", quantity: 2, unit_price: 20 },
        { sku: "LI-DRAFT-001", quantity: 2, unit_price: 30 },
      ])
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const draft = await buildOrderDraft(parsed.value);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    // سطرا نفس المنتج بنفس الثمن: سطر واحد بمجموع الكمية، مع تنبيه.
    const okLines = draft.draft.items.filter((i) => i.sku === "LI-OK-001");
    expect(okLines).toHaveLength(1);
    expect(okLines[0].quantity).toBe(3);
    expect(draft.warnings.map((w) => w.message).join("\n")).toMatch(/مكرّر في 2 أسطر بنفس الثمن — دُمج في سطر واحد بكمية 3/);
    const okBefore = await stockOf("LI-OK-001");
    const result = await createManualOrder(
      input(draft.draft.items.map((i) => ({ productId: i.productId, quantity: i.quantity })))
    );
    expect(result.ok).toBe(true);
    expect(await stockOf("LI-OK-001")).toBe(okBefore - 3);
    expect(await stockOf("LI-DRAFT-001")).toBe(4);
    expect(await statusOf("LI-DRAFT-001")).toBe("draft");
  });

  test("نفس المنتج بثمنين مختلفين في البون: رفض بذكر الثمنين، لا اختيار ثمن بدل المدير", async () => {
    const parsed = parseOrderJson(
      bon([
        { sku: "LI-OK-001", quantity: 1, unit_price: 20 },
        { sku: "LI-OK-001", quantity: 1, unit_price: 18 },
      ])
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const draft = await buildOrderDraft(parsed.value);
    expect(draft.ok).toBe(false);
    if (!draft.ok) expect(draft.errors.map((e) => e.message).join("\n")).toMatch(/مكرّر في 2 أسطر بأثمنة مختلفة \(20 و 18\)/);
  });

  test("أسطر مكرّرة يتجاوز مجموعها المخزون (وكل سطر وحده داخله): رفض بالمجموع", async () => {
    const stock = await stockOf("LI-OK-001");
    const half = Math.floor(stock / 2) + 1;
    const parsed = parseOrderJson(
      bon([
        { sku: "LI-OK-001", quantity: half, unit_price: 20 },
        { sku: "LI-OK-001", quantity: half, unit_price: 20 },
      ])
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const draft = await buildOrderDraft(parsed.value);
    expect(draft.ok).toBe(false);
    if (!draft.ok) expect(draft.errors.map((e) => e.message).join("\n")).toContain(`ومجموع أسطره في البون ${half * 2}`);
  });
});
