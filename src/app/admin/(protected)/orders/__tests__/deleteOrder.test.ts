import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { createOrder } from "@/lib/orders/createOrder";

// اختبار تكامل حقيقي على قاعدة بيانات حية — الهدف منه بالذات التحقّق من أن
// الحذف يعتمد فعلاً على المفاتيح الأجنبية الموجودة في المخطَّط (CASCADE على
// order_items وorder_status_history، وSET NULL على stock_movements). محاكاة
// القاعدة هنا كانت ستُخفي بالضبط ما نريد إثباته.
//
// وصار للحذف واجبان إضافيان يختبرهما هذا الملف: إرجاع المخزون **مرة واحدة**،
// وكتابة سجل في order_deletions. قبلهما كان الحذف يترك الكميات مخصومة إلى
// الأبد (2,103 وحدة عبر 144 منتجاً على الإنتاج) بلا أي أثر لمن حذف ولا لما
// كان في الطلب.
//
// getAdminUser تحتاج جلسة Supabase Auth حقيقية غير متاحة في الاختبارات،
// فنُحاكيها بمدير بدور "admin". isOwnerAdmin يبقى المنطق الحقيقي (نستورده
// من الوحدة الأصلية) حتى لا نُضعِف فحص الصلاحية الذي نختبره.
const getAdminUserMock = vi.fn();
vi.mock("@/lib/auth/requireAdmin", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/requireAdmin")>(
    "@/lib/auth/requireAdmin"
  );
  return { ...actual, getAdminUser: () => getAdminUserMock() };
});

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const { deleteOrder } = await import("@/app/admin/(protected)/orders/actions");

const OWNER = { id: "test-owner", email: "owner@local", role: "admin" as const };
const STAFF = { id: "test-staff", email: "staff@local", role: "staff" as const };

// سبب حقيقي بطول مقبول — الحذف صار يرفض أقلّ من عشرة أحرف.
const DELETION_REASON = "تنظيف بيانات اختبار تكامل";

// الحذف صار يرفض أي طلب حيّ: يُنهى أولاً (ملغى/راجع) فيُرجَع المخزون
// ويُسجَّل السبب والتاريخ، ثم يُحذف إن كان لا بدّ. فكل اختبار حذف يُنهي
// طلبه أولاً — وهذا هو العقد الجديد، لا تفصيل في التهيئة.
async function endOrder(orderId: number, status: "cancelled" | "returned" = "cancelled") {
  const [row] = await sql<{ quantity: number }[]>`
    select quantity from public.order_items
    where order_id = ${orderId} and line_status = 'reserved' limit 1
  `;
  await sql`update public.orders set status = ${status}, cancellation_reason = 'not_confirmed' where id = ${orderId}`;
  if (row) {
    await sql`
      update public.products set stock_quantity = stock_quantity + ${row.quantity}
      where id = ${fixtureProductId}
    `;
    await sql`
      insert into public.stock_movements (product_id, variant_id, order_id, quantity_delta, reason)
      values (${fixtureProductId}, null, ${orderId}, ${row.quantity}, 'order_cancelled')
    `;
  }
}

const TEST_PHONE_PREFIX = "069999";
let phoneCounter = 0;
let fixtureProductId: number;

async function makeOrder(): Promise<{ id: number; orderNumber: string }> {
  phoneCounter += 1;
  const result = await createOrder({
    items: [{ productId: fixtureProductId, variantId: null, quantity: 4 }],
    customer: {
      fullName: "زبون اختبار الحذف",
      phone: `${TEST_PHONE_PREFIX}${String(phoneCounter).padStart(4, "0")}`,
      city: "مراكش",
      address: "عنوان اختبار",
      notes: null,
    },
    idempotencyKey: randomUUID(),
    requestContext: undefined,
  });
  if (!result.ok) throw new Error("fixture order failed: " + JSON.stringify(result.errors));
  const [row] = await sql<{ id: number; order_number: string }[]>`
    select id, order_number from public.orders where public_reference = ${result.publicReference}
  `;
  return { id: row.id, orderNumber: row.order_number };
}

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const [product] = await sql<{ id: number }[]>`
    insert into public.products (
      sku, slug, category_id, name_ar, unit_label,
      min_order_qty, qty_increment, purchase_price, sale_price, stock_quantity, status
    ) values (
      'TEST-FIXTURE-DELETE-ORDER', 'test-fixture-delete-order', ${category.id},
      'منتج اختبار حذف الطلبات', 'قطعة', 1, 1, 100.00, 300.00, 500, 'published'
    )
    on conflict (sku) do update set stock_quantity = 500
    returning id
  `;
  fixtureProductId = product.id;
});

afterAll(async () => {
  await sql`delete from public.stock_movements where product_id = ${fixtureProductId}`;
  await sql`delete from public.orders where customer_phone like ${TEST_PHONE_PREFIX + "%"}`;
  await sql`delete from public.order_deletions where customer_phone like ${TEST_PHONE_PREFIX + "%"}`;
  await sql`delete from public.products where sku = 'TEST-FIXTURE-DELETE-ORDER'`;
});

describe("deleteOrder — معطَّل نهائياً (2026-12-12)", () => {
  // قرار صاحب المشروع: التاريخ التجاري يُحفظ كاملاً، فلا حذف نهائي لأي
  // طلبية. البديل: الإلغاء (يُرجع المخزون) ثم الأرشفة (تُخفي فقط).
  test("المالك نفسه يُرفض، والطلبية وسطورها وسجلها والمخزون كما هي", async () => {
    getAdminUserMock.mockResolvedValue(OWNER);
    const order = await makeOrder();
    await endOrder(order.id);
    const [stockBefore] = await sql<{ s: number }[]>`select stock_quantity s from public.products where id = ${fixtureProductId}`;
    const result = await deleteOrder(order.id, DELETION_REASON);
    expect(result.error).toMatch(/معطَّل/);
    const [still] = await sql`select id from public.orders where id = ${order.id}`;
    expect(still).toBeTruthy();
    const items = await sql`select id from public.order_items where order_id = ${order.id}`;
    expect(items.length).toBe(1);
    const logs = await sql`select id from public.order_deletions where order_id = ${order.id}`;
    expect(logs.length).toBe(0);
    const [stockAfter] = await sql<{ s: number }[]>`select stock_quantity s from public.products where id = ${fixtureProductId}`;
    expect(stockAfter.s).toBe(stockBefore.s);
  });

  test("حساب غير مالك أو بلا جلسة يُرفض كذلك", async () => {
    const order = await makeOrder();
    await endOrder(order.id);
    getAdminUserMock.mockResolvedValue(STAFF);
    expect((await deleteOrder(order.id, DELETION_REASON)).error).toBeTruthy();
    getAdminUserMock.mockResolvedValue(null);
    expect((await deleteOrder(order.id, DELETION_REASON)).error).toMatch(/غير مصرَّح/);
    const [still] = await sql`select id from public.orders where id = ${order.id}`;
    expect(still).toBeTruthy();
  });
});
