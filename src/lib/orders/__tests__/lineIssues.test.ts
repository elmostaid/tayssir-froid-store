import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

/**
 * «أحد المنتجات في سلتك لم يعد متوفراً» — بلا اسم ولا سبب.
 *
 * السبب الحقيقي: البحث واستيراد البون يقرآن كل المنتجات، والحفظ لا يقبل إلا
 * المنشور في تصنيف مفعَّل. هذه الاختبارات تُثبت أن الحفظ صار يقول **أيّ
 * منتج ولماذا، وكلَّها دفعة واحدة**، وأنه **لم يتساهل** في أي قاعدة: لا
 * طلب يُكتب، ولا مخزون يتحرّك، والمنتج غير المنشور يبقى مرفوضاً.
 */

vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn() }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { updateOrderLines } = await import("@/lib/orders/updateOrderLines");
const { diagnoseOrderLines } = await import("@/lib/orders/lineIssues");
const { searchProductsForOrder } = await import("@/lib/queries/adminProductSearch");
const { buildOrderDraft, parseOrderJson } = await import("@/lib/orders/importOrder");

const PHONE = "0655000777";
const SKUS = ["LI-OK-001", "LI-DRAFT-001", "LI-ARCH-001", "LI-HIDDENCAT-001", "LI-OOS-001"];
const HIDDEN_CATEGORY = "li-hidden-category";
const GONE_ID = 987_654_321;
const ids: Record<string, number> = {};

const stockOf = async (sku: string) =>
  (await sql<{ stock_quantity: number }[]>`select stock_quantity from public.products where sku = ${sku}`)[0]
    .stock_quantity;
const ordersOfPhone = async () =>
  (await sql<{ n: number }[]>`select count(*)::int as n from public.orders where customer_phone = ${PHONE}`)[0].n;

function input(items: { productId: number; quantity: number }[]) {
  return {
    customer: { fullName: "زبون تشخيص", phone: PHONE, city: "فاس", address: "حي الأمل", notes: null },
    source: "whatsapp" as const,
    deliveryFee: 0,
    createdByEmail: "owner@local",
    items: items.map((i) => ({ ...i, variantId: null, unitPriceOverride: null })),
    acknowledgeBelowCost: true,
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
    ('LI-DRAFT-001', 'li-draft-001', ${category.id}, 'راس صفارة تجريبي', 'قطعة', 1, 1, 10, 20, 50, 'draft'),
    ('LI-ARCH-001', 'li-arch-001', ${category.id}, 'قطعة مؤرشفة', 'قطعة', 1, 1, 10, 20, 50, 'archived'),
    ('LI-HIDDENCAT-001', 'li-hiddencat-001', ${hidden.id}, 'قطعة في تصنيف مخفي', 'قطعة', 1, 1, 10, 20, 50, 'published'),
    ('LI-OOS-001', 'li-oos-001', ${category.id}, 'قطعة موقوفة على الموقع', 'قطعة', 1, 1, 10, 20, 30, 'out_of_stock')
    on conflict (sku) do nothing
  `;
  const rows = await sql<{ id: number; sku: string }[]>`select id, sku from public.products where sku = any(${SKUS})`;
  for (const r of rows) ids[r.sku] = Number(r.id);
});

afterAll(async () => {
  await sql`delete from public.orders where customer_phone = ${PHONE}`;
  await sql`delete from public.products where sku = any(${SKUS})`;
  await sql`delete from public.categories where slug = ${HIDDEN_CATEGORY}`;
});

describe("تشخيص سطور الطلب اليدوي", () => {
  test("كل المشاكل دفعة واحدة، كلٌّ باسمه ومرجعه وسببه الدقيق", async () => {
    const issues = await diagnoseOrderLines(
      [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 2 },
        { productId: ids["LI-DRAFT-001"], variantId: null, quantity: 3 },
        { productId: ids["LI-ARCH-001"], variantId: null, quantity: 1 },
        { productId: ids["LI-HIDDENCAT-001"], variantId: null, quantity: 1 },
        { productId: GONE_ID, variantId: null, quantity: 1 },
        { productId: ids["LI-OOS-001"], variantId: null, quantity: 5 },
      ],
      { checkStock: true }
    );
    const byReason = Object.fromEntries(issues.map((i) => [i.reason, i]));
    expect(issues.map((i) => i.reason).sort()).toEqual(["archived", "category_inactive", "deleted", "draft"]);
    expect(byReason.draft).toMatchObject({ sku: "LI-DRAFT-001", name: "راس صفارة تجريبي" });
    expect(byReason.draft.message).toContain("راس صفارة تجريبي");
    expect(byReason.draft.message).toContain("LI-DRAFT-001");
    expect(byReason.draft.message).toContain("غير منشور");
    expect(byReason.category_inactive.message).toContain("تصنيف معطَّل للاختبار");
    expect(byReason.deleted).toMatchObject({ productId: GONE_ID, sku: null, name: null });
    // «موقوف على الموقع» (out_of_stock) ومنتج سليم: الطلب اليدوي يقبلهما كما كان.
    expect(issues.some((i) => i.productId === ids["LI-OOS-001"] || i.productId === ids["LI-OK-001"])).toBe(false);
  });

  test("المخزون يُقارن بمجموع السطور المكرّرة، ويُذكر المتاح", async () => {
    const issues = await diagnoseOrderLines(
      [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 6 },
        { productId: ids["LI-OK-001"], variantId: null, quantity: 6 },
      ],
      { checkStock: true }
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ reason: "insufficient_stock", available: 10 });
    expect(issues[0].message).toContain("المطلوب 12");
    // التعديل لا يفحص المخزون (يحفظ السطر «غير متوفر» كما كان).
    expect(
      await diagnoseOrderLines([{ productId: ids["LI-OK-001"], variantId: null, quantity: 99 }], { checkStock: false })
    ).toEqual([]);
  });
});

describe("الحفظ: يقول كل شيء ولا يتساهل في أي قاعدة", () => {
  test("طلب فيه منتجات مرفوضة: كل الأخطاء تحمل تشخيصها، ولا طلب ولا حركة مخزون", async () => {
    const before = { ok: await stockOf("LI-OK-001"), draft: await stockOf("LI-DRAFT-001") };
    const result = await createManualOrder(
      input([
        { productId: ids["LI-OK-001"], quantity: 20 }, // يتجاوز المخزون (10)
        { productId: ids["LI-DRAFT-001"], quantity: 2 },
        { productId: GONE_ID, quantity: 1 },
      ])
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const reasons = result.errors.map((e) => e.issue?.reason).sort();
    expect(reasons).toEqual(["deleted", "draft", "insufficient_stock"]);
    expect(result.errors[0].message).toMatch(/3 منتجات تمنع حفظ الطلب/);
    expect(result.errors.every((e) => e.field.startsWith("item:"))).toBe(true);
    // لا شيء كُتب.
    expect(await ordersOfPhone()).toBe(0);
    expect(await stockOf("LI-OK-001")).toBe(before.ok);
    expect(await stockOf("LI-DRAFT-001")).toBe(before.draft);
  });

  test("القاعدة لم تتغيّر: المنتج غير المنشور يبقى مرفوضاً ولو بمخزون كافٍ", async () => {
    const result = await createManualOrder(input([{ productId: ids["LI-DRAFT-001"], quantity: 1 }]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0].issue?.reason).toBe("draft");
    expect(await ordersOfPhone()).toBe(0);
  });

  test("بعد التصحيح (خفض الكمية وإزالة المرفوض) يُحفظ الطلب ويُحجز المخزون عادياً", async () => {
    const before = await stockOf("LI-OK-001");
    const result = await createManualOrder(
      input([
        { productId: ids["LI-OK-001"], quantity: 4 },
        { productId: ids["LI-OOS-001"], quantity: 2 },
      ])
    );
    expect(result.ok).toBe(true);
    expect(await stockOf("LI-OK-001")).toBe(before - 4);
    expect(await ordersOfPhone()).toBe(1);
  });

  test("تعديل طلب قائم بإضافة منتج غير منشور: رفضٌ بالاسم والسبب، ولا تغيير", async () => {
    const [order] = await sql<{ id: number }[]>`
      select id from public.orders where customer_phone = ${PHONE} order by id desc limit 1
    `;
    const before = await stockOf("LI-OK-001");
    const result = await updateOrderLines({
      orderId: Number(order.id),
      items: [
        { productId: ids["LI-OK-001"], variantId: null, quantity: 4, unitPriceOverride: null },
        { productId: ids["LI-DRAFT-001"], variantId: null, quantity: 1, unitPriceOverride: null },
      ],
      deliveryFee: null,
      changedByEmail: "owner@local",
      acknowledgeBelowCost: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[0].issue).toMatchObject({ reason: "draft", sku: "LI-DRAFT-001" });
    }
    expect(await stockOf("LI-OK-001")).toBe(before);
  });
});

describe("التنبيه قبل الحفظ", () => {
  test("البحث يعلّم المنتج غير المنشور والمخفي بسببه", async () => {
    const results = await searchProductsForOrder("LI-");
    const reason = (sku: string) => results.find((r) => r.sku === sku)?.blockedReason;
    expect(reason("LI-OK-001")).toBeNull();
    expect(reason("LI-OOS-001")).toBeNull();
    expect(reason("LI-DRAFT-001")).toBe("draft");
    expect(reason("LI-ARCH-001")).toBe("archived");
    expect(reason("LI-HIDDENCAT-001")).toBe("category_inactive");
  });

  test("استيراد البون ينبّه بالاسم إلى المنتج غير المنشور", async () => {
    const parsed = parseOrderJson(
      JSON.stringify({
        customer_name: "زبون",
        phone: "0600000000",
        city: "فاس",
        address: "حي",
        source: "whatsapp",
        delivery_fee: 0,
        notes: "",
        items: [
          { sku: "LI-OK-001", quantity: 1, unit_price: 20 },
          { sku: "LI-DRAFT-001", quantity: 1, unit_price: 20 },
        ],
      })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const draft = await buildOrderDraft(parsed.value);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    expect(draft.warnings.map((w) => w.message).join("\n")).toMatch(/راس صفارة تجريبي.*غير منشور/);
  });
});
