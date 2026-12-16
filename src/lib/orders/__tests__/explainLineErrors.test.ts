import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";

// الطلب اليدوي لا يُرسل Purchase — نعزل CAPI كما في manualOrders.test.ts.
vi.mock("@/lib/pixel/capi", () => ({ sendCapiEvent: vi.fn() }));

const { createManualOrder } = await import("@/lib/orders/createManualOrder");
const { updateOrderLines } = await import("@/lib/orders/updateOrderLines");
const { resolveOrderLines, MANUAL_LINE_RULES, UNAVAILABLE_PRODUCT_MESSAGE } = await import("@/lib/orders/resolveLines");

const PHONE = "0655000777";
const SKUS = ["EXP-OK-01", "EXP-DRAFT-01", "EXP-ARCH-01", "EXP-CAT-01"];
const MISSING_ID = 987654321;
const ids: Record<string, number> = {};
let inactiveCategoryId = 0;

const stockOf = async (sku: string) =>
  (await sql<{ stock_quantity: number }[]>`select stock_quantity from public.products where sku = ${sku}`)[0].stock_quantity;
const statusOf = async (sku: string) =>
  (await sql<{ status: string }[]>`select status from public.products where sku = ${sku}`)[0].status;
const ordersCount = async () =>
  Number((await sql<{ n: string }[]>`select count(*) as n from public.orders where customer_phone = ${PHONE}`)[0].n);

const customer = () => ({ fullName: "زبون اختبار", phone: PHONE, city: "فاس", address: "حي الاختبار", notes: null });
const create = (items: { productId: number; quantity: number }[]) =>
  createManualOrder({
    customer: customer(),
    source: "whatsapp",
    deliveryFee: 30,
    createdByEmail: "admin@test.local",
    items: items.map((i) => ({ ...i, variantId: null })),
  });

beforeAll(async () => {
  const [active] = await sql<{ id: number }[]>`select id from public.categories where is_active order by id limit 1`;
  const [inactive] = await sql<{ id: number }[]>`
    insert into public.categories (name_ar, slug, is_active) values ('قسم موقوف للاختبار', 'exp-inactive-cat', false) returning id
  `;
  inactiveCategoryId = inactive.id;
  const rows = await sql<{ id: number; sku: string }[]>`
    insert into public.products (sku, slug, category_id, name_ar, unit_label, min_order_qty, qty_increment,
      purchase_price, sale_price, stock_quantity, status)
    values
      ('EXP-OK-01', 'exp-ok-01', ${active.id}, 'منتج منشور', 'قطعة', 1, 1, 50, 100, 20, 'published'),
      ('EXP-DRAFT-01', 'exp-draft-01', ${active.id}, 'منتج مسودة', 'قطعة', 1, 1, 50, 100, 20, 'draft'),
      ('EXP-ARCH-01', 'exp-arch-01', ${active.id}, 'منتج مؤرشف', 'قطعة', 1, 1, 50, 100, 20, 'archived'),
      ('EXP-CAT-01', 'exp-cat-01', ${inactive.id}, 'منتج في قسم موقوف', 'قطعة', 1, 1, 50, 100, 20, 'published')
    returning id, sku
  `;
  for (const row of rows) ids[row.sku] = Number(row.id);
});

afterAll(async () => {
  await sql`delete from public.orders where customer_phone = ${PHONE}`;
  await sql`delete from public.products where sku = any(${SKUS})`;
  await sql`delete from public.categories where id = ${inactiveCategoryId}`;
});

describe("رفض حفظ الطلب اليدوي: اسم المنتج والسبب الدقيق", () => {
  test("كل منتج مرفوض يُذكر باسمه ومرجعه وسببه، على سطره، ولا يُنشأ أي طلب", async () => {
    const before = { orders: await ordersCount(), stock: await stockOf("EXP-OK-01") };
    const result = await create([
      { productId: ids["EXP-OK-01"], quantity: 2 },
      { productId: ids["EXP-DRAFT-01"], quantity: 1 },
      { productId: ids["EXP-ARCH-01"], quantity: 1 },
      { productId: ids["EXP-CAT-01"], quantity: 1 },
      { productId: MISSING_ID, quantity: 1 },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const byField = Object.fromEntries(result.errors.map((e) => [e.field, e.message]));
    expect(Object.keys(byField).sort()).toEqual(
      [ids["EXP-DRAFT-01"], ids["EXP-ARCH-01"], ids["EXP-CAT-01"], MISSING_ID].map((id) => `item:${id}:base`).sort(),
    );
    expect(byField[`item:${ids["EXP-DRAFT-01"]}:base`]).toBe(
      "«منتج مسودة» (EXP-DRAFT-01) غير منشور (مسودة)، فلا يمكن بيعه. انشره من صفحة المنتج أو احذفه من الطلب.",
    );
    expect(byField[`item:${ids["EXP-ARCH-01"]}:base`]).toBe(
      "«منتج مؤرشف» (EXP-ARCH-01) مؤرشف، فلا يمكن بيعه. احذفه من الطلب أو استبدله بمنتج آخر.",
    );
    expect(byField[`item:${ids["EXP-CAT-01"]}:base`]).toBe(
      "«منتج في قسم موقوف» (EXP-CAT-01) في قسم غير مفعّل («قسم موقوف للاختبار»)، فلا يمكن بيعه. فعّل القسم أو احذف المنتج من الطلب.",
    );
    expect(byField[`item:${MISSING_ID}:base`]).toBe(`منتج محذوف من الكتالوج (رقم ${MISSING_ID}) — احذفه من الطلب.`);
    // لا شيء حُفظ ولا شيء حُجز.
    expect(await ordersCount()).toBe(before.orders);
    expect(await stockOf("EXP-OK-01")).toBe(before.stock);
  });

  test("قواعد البيع لم تتغيّر: المسودة والمؤرشف يبقيان مرفوضين، ولا تتغيّر حالتهما", async () => {
    for (const sku of ["EXP-DRAFT-01", "EXP-ARCH-01"]) {
      const result = await create([{ productId: ids[sku], quantity: 1 }]);
      expect(result.ok).toBe(false);
    }
    expect(await statusOf("EXP-DRAFT-01")).toBe("draft");
    expect(await statusOf("EXP-ARCH-01")).toBe("archived");
    expect(await stockOf("EXP-DRAFT-01")).toBe(20);
  });

  test("رسالة الموقع للزبون لا تتغيّر: resolveOrderLines يُرجع الرسالة العامة نفسها", async () => {
    const { errors } = await resolveOrderLines(
      [{ productId: ids["EXP-DRAFT-01"], variantId: null, quantity: 1 }],
      MANUAL_LINE_RULES,
    );
    expect(errors).toEqual([{ field: `item:${ids["EXP-DRAFT-01"]}:base`, message: UNAVAILABLE_PRODUCT_MESSAGE }]);
    expect(UNAVAILABLE_PRODUCT_MESSAGE).toBe("أحد المنتجات في سلتك لم يعد متوفراً. الرجاء إزالته من السلة.");
  });

  test("المخزون الناقص: نفس القاعدة القديمة، والرسالة تسمّي المنتج على سطره", async () => {
    const before = await stockOf("EXP-OK-01");
    const result = await create([{ productId: ids["EXP-OK-01"], quantity: before + 5 }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0].field).toBe(`item:${ids["EXP-OK-01"]}:base`);
    expect(result.errors[0].message).toContain("منتج منشور");
    expect(await stockOf("EXP-OK-01")).toBe(before);
  });

  test("بعد التصحيح (حذف المرفوض) يُحفظ الطلب عادياً ويُحجز المخزون كما قبل", async () => {
    const before = await stockOf("EXP-OK-01");
    const result = await create([{ productId: ids["EXP-OK-01"], quantity: 2 }]);
    expect(result.ok).toBe(true);
    expect(await stockOf("EXP-OK-01")).toBe(before - 2);
  });

  test("تعديل طلب قائم: إضافة منتج مسودة تُرفض باسمه وسببه، والطلب يبقى كما هو", async () => {
    const created = await create([{ productId: ids["EXP-OK-01"], quantity: 1 }]);
    if (!created.ok) throw new Error("تعذّر تهيئة الطلب");
    const itemsBefore = await sql`select product_id, quantity from public.order_items where order_id = ${created.orderId} order by id`;
    const result = await updateOrderLines({
      orderId: created.orderId,
      items: [
        { productId: ids["EXP-OK-01"], variantId: null, quantity: 1 },
        { productId: ids["EXP-DRAFT-01"], variantId: null, quantity: 1 },
      ],
      deliveryFee: null,
      changedByEmail: "admin@test.local",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual([
      {
        field: `item:${ids["EXP-DRAFT-01"]}:base`,
        message: "«منتج مسودة» (EXP-DRAFT-01) غير منشور (مسودة)، فلا يمكن بيعه. انشره من صفحة المنتج أو احذفه من الطلب.",
      },
    ]);
    const itemsAfter = await sql`select product_id, quantity from public.order_items where order_id = ${created.orderId} order by id`;
    expect(itemsAfter).toEqual(itemsBefore);
  });
});
