import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// المحرّر يستورد إجراء البحث (خادم) — لا يُستدعى في هذه الاختبارات.
vi.mock("@/app/admin/(protected)/orders/actions", () => ({ searchProductsAction: vi.fn() }));

const { OrderLinesEditor, SaveErrorBanner, lineErrorsFrom } = await import("@/components/admin/OrderLinesEditor");

const line = (productId: number, name: string, sku: string) => ({
  productId,
  sku,
  name,
  quantity: 2,
  unitPrice: 100,
  purchasePrice: 50,
  stockQuantity: 10,
  reservedQuantity: 0,
});
const LINES = [line(11, "منتج سليم", "OK-11"), line(22, "منتج مسودة", "DR-22")];
const DRAFT_MESSAGE = "«منتج مسودة» (DR-22) غير منشور (مسودة)، فلا يمكن بيعه. انشره من صفحة المنتج أو احذفه من الطلب.";

afterEach(cleanup);

describe("تمييز المنتج الذي منع الحفظ", () => {
  test("lineErrorsFrom يأخذ أخطاء السطور فقط، بمعرّف المنتج", () => {
    expect(
      lineErrorsFrom([
        { field: "customerPhone", message: "الهاتف" },
        { field: "item:22:base", message: DRAFT_MESSAGE },
      ]),
    ).toEqual({ 22: DRAFT_MESSAGE });
    expect(lineErrorsFrom([{ field: "general", message: "x" }])).toBeUndefined();
    expect(lineErrorsFrom(undefined)).toBeUndefined();
  });

  test("السطر المرفوض وحده بالأحمر مع سببه، والسطر السليم عادي", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={30} lineErrors={{ 22: DRAFT_MESSAGE }} />);
    const bad = document.getElementById("order-line-22")!;
    const good = document.getElementById("order-line-11")!;
    expect(bad.getAttribute("data-line-error")).toBe("true");
    expect(bad.className).toContain("border-red-500");
    expect(within(bad).getByRole("alert").textContent).toContain(DRAFT_MESSAGE);
    expect(good.getAttribute("data-line-error")).toBeNull();
    expect(within(good).queryByRole("alert")).toBeNull();
  });

  test("تعديل السطر المرفوض يزيل اللون الأحمر، والبيانات المدخلة تبقى", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={30} lineErrors={{ 22: DRAFT_MESSAGE }} />);
    const bad = document.getElementById("order-line-22")!;
    const quantity = within(bad).getByRole("spinbutton", { name: "الكمية" });
    fireEvent.change(quantity, { target: { value: "3" } });
    expect(bad.getAttribute("data-line-error")).toBeNull();
    expect(within(bad).queryByRole("alert")).toBeNull();
    // باقي الطلب لم يتغيّر: السطران موجودان والكمية الجديدة محفوظة.
    expect(document.getElementById("order-line-11")).not.toBeNull();
    expect((quantity as HTMLInputElement).value).toBe("3");
  });

  test("حذف السطر المرفوض يتركه يختفي ويبقى الباقي", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={30} lineErrors={{ 22: DRAFT_MESSAGE }} />);
    fireEvent.click(within(document.getElementById("order-line-22")!).getByRole("button", { name: "حذف" }));
    expect(document.getElementById("order-line-22")).toBeNull();
    expect(document.getElementById("order-line-11")).not.toBeNull();
  });

  test("رسالة الحفظ: منتج واحد ← سببه؛ عدة منتجات ← كلها بأسمائها مع زر الانتقال", () => {
    const { rerender } = render(<SaveErrorBanner error={DRAFT_MESSAGE} lineErrors={{ 22: DRAFT_MESSAGE }} />);
    expect(screen.getByRole("alert").textContent).toContain(DRAFT_MESSAGE);
    expect(screen.getByRole("button", { name: "الانتقال إلى المنتج المعني" })).toBeTruthy();

    rerender(<SaveErrorBanner error={DRAFT_MESSAGE} lineErrors={{ 22: DRAFT_MESSAGE, 33: "«منتج مؤرشف» (AR-33) مؤرشف" }} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("2 منتجات تمنع حفظ الطلب");
    expect(alert.textContent).toContain("منتج مسودة");
    expect(alert.textContent).toContain("منتج مؤرشف");

    rerender(<SaveErrorBanner error="تعذّر حفظ الطلب بسبب مشكلة تقنية." lineErrors={undefined} />);
    expect(screen.getByRole("alert").textContent).toBe("تعذّر حفظ الطلب بسبب مشكلة تقنية.");
    expect(screen.queryByRole("button", { name: "الانتقال إلى المنتج المعني" })).toBeNull();
  });
});
