import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { LineIssue } from "@/lib/orders/lineIssueTypes";

/**
 * محرّر السطور يعرض كل المنتجات التي تمنع الحفظ: البطاقة بالأحمر، والسبب
 * بالاسم، وأزرار التصحيح — ثم يُعيد التحقق تلقائياً بعد كل تعديل، دون أن
 * يلمس باقي السطور.
 */

const checkMock = vi.hoisted(() => vi.fn());
vi.mock("@/app/admin/(protected)/orders/actions", () => ({
  searchProductsAction: vi.fn(async () => ({ ok: true, results: [] })),
  checkOrderLinesAction: checkMock,
}));

const { OrderLinesEditor } = await import("@/components/admin/OrderLinesEditor");

const line = (productId: number, name: string, quantity: number, stockQuantity = 50) => ({
  productId,
  sku: `TF-${productId}`,
  name,
  quantity,
  unitPrice: 20,
  purchasePrice: 10,
  stockQuantity,
  reservedQuantity: 0,
});

const archivedIssue: LineIssue = {
  productId: 2,
  variantId: null,
  reason: "archived",
  sku: "TF-2",
  name: "راس صفارة",
  imagePath: "x.webp",
  imageUrl: "https://example.test/x.webp",
  quantity: 3,
  available: null,
  message: "«راس صفارة» (TF-2) مؤرشف، فلا يُباع.",
};
const stockIssue: LineIssue = {
  productId: 3,
  variantId: null,
  reason: "insufficient_stock",
  sku: "TF-3",
  name: "غاز",
  imagePath: null,
  quantity: 9,
  available: 4,
  message: "المخزون المتوفر من «غاز» (TF-3) هو 4 والمطلوب 9.",
};

afterEach(() => {
  cleanup();
  checkMock.mockReset();
  vi.useRealTimers();
});

describe("المنتجات التي تمنع الحفظ", () => {
  test("كلها معروضة دفعة واحدة، وبطاقاتها بالأحمر مع الصورة والسبب، والسليم يبقى عادياً", () => {
    render(
      <OrderLinesEditor
        initialLines={[line(1, "قطعة سليمة", 2), line(2, "راس صفارة", 3), line(3, "غاز", 9, 4)]}
        initialDeliveryFee={0}
        saveIssues={[archivedIssue, stockIssue]}
        overStockBlocksSave
      />
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("2 منتجات تمنع حفظ الطلب");
    expect(alert.textContent).toContain("راس صفارة");
    expect(alert.textContent).toContain("منتج مؤرشف");
    expect(alert.textContent).toContain("المخزون غير كافٍ");
    expect(within(alert).getByRole("button", { name: "الانتقال إلى المنتج الذي فيه المشكلة" })).toBeTruthy();

    const bad = document.getElementById("order-line-2")!;
    expect(bad.className).toContain("border-red-500");
    expect(bad.getAttribute("data-issue")).toBe("archived");
    expect(bad.querySelector("img")?.getAttribute("src")).toBe("https://example.test/x.webp");
    expect(within(bad).getByRole("link", { name: /فتح صفحة المنتج/ }).getAttribute("href")).toBe("/admin/products/2");
    expect(document.getElementById("order-line-1")!.className).not.toContain("border-red-500");
  });

  test("زر «الانتقال» يمرّر إلى البطاقة المعنية", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(
      <OrderLinesEditor initialLines={[line(1, "قطعة", 1), line(2, "راس صفارة", 3)]} initialDeliveryFee={0} saveIssues={[archivedIssue]} />
    );
    fireEvent.click(screen.getByRole("button", { name: "الانتقال إلى المنتج الذي فيه المشكلة" }));
    expect(scroll).toHaveBeenCalled();
    expect(scroll.mock.contexts[0]).toBe(document.getElementById("order-line-2"));
  });

  test("ضبط الكمية على المتوفر، والإزالة، يُبقيان باقي السطور كما هي", () => {
    render(
      <OrderLinesEditor
        initialLines={[line(1, "قطعة سليمة", 2), line(2, "راس صفارة", 3), line(3, "غاز", 9, 4)]}
        initialDeliveryFee={15}
        saveIssues={[archivedIssue, stockIssue]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "اجعل الكمية 4 (المتوفر)" }));
    const qty = document.querySelector<HTMLInputElement>('#order-line-3 input[type="number"]')!;
    expect(qty.value).toBe("4");

    fireEvent.click(within(document.getElementById("order-line-2")!).getByRole("button", { name: "إزالة من الطلب" }));
    expect(document.getElementById("order-line-2")).toBeNull();
    // السطر السليم وثمنه ومصاريف التوصيل لم تتغيّر.
    const kept = document.querySelectorAll<HTMLInputElement>('input[name="productId"]');
    expect([...kept].map((i) => i.value)).toEqual(["1", "3"]);
    expect(document.querySelector<HTMLInputElement>('input[name="deliveryFee"]')!.value).toBe("15");
  });

  test("إعادة التحقق تلقائياً بعد التعديل، ورسالة «تم الحل» حين لا تبقى مشاكل", async () => {
    vi.useFakeTimers();
    checkMock.mockResolvedValue({ ok: true, issues: [] });
    render(
      <OrderLinesEditor
        initialLines={[line(1, "قطعة سليمة", 2), line(2, "راس صفارة", 3)]}
        initialDeliveryFee={0}
        checkMode="create"
        saveIssues={[archivedIssue]}
      />
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(within(document.getElementById("order-line-2")!).getByRole("button", { name: "إزالة من الطلب" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(checkMock).toHaveBeenLastCalledWith([{ productId: 1, quantity: 2, reservedQuantity: 0 }], "create");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("تم حلّ كل المشاكل");
  });

  test("الفحص الحيّ يكتشف المشكلة قبل الحفظ (منتج أُضيف من البحث أو البون)", async () => {
    vi.useFakeTimers();
    checkMock.mockResolvedValue({ ok: true, issues: [archivedIssue] });
    render(
      <OrderLinesEditor initialLines={[line(1, "قطعة", 1), line(2, "راس صفارة", 3)]} initialDeliveryFee={0} checkMode="create" />
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(screen.getByRole("alert").textContent).toContain("منتج واحد يمنع حفظ الطلب");
    expect(document.getElementById("order-line-2")!.getAttribute("data-issue")).toBe("archived");
  });
});
