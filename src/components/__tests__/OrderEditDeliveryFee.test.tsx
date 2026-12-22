import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// المحرّر يستورد إجراءات الخادم — لا تُستدعى هنا.
vi.mock("@/app/admin/(protected)/orders/actions", () => ({ searchProductsAction: vi.fn(), updateOrderLinesAction: vi.fn() }));

const { formatMad } = await import("@/lib/format");
const { OrderLinesEditor } = await import("@/components/admin/OrderLinesEditor");
const { OrderItemsEditForm } = await import("@/components/admin/OrderItemsEditForm");

const LINES = [
  { productId: 11, sku: "A-11", name: "قطعة", quantity: 2, unitPrice: 100, purchasePrice: 50, stockQuantity: 10, reservedQuantity: 2 },
];
const feeInput = () => document.querySelector('input[name="deliveryFee"]') as HTMLInputElement;

afterEach(cleanup);

describe("تعديل محتوى الطلب: 0 درهم ≠ غير محدَّدة", () => {
  test("مصاريف غير محدَّدة تبقى فارغة (تُرسَل فارغة = تبقى غير محدَّدة)، لا 0", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={null} />);
    expect(feeInput().value).toBe("");
    expect(feeInput().placeholder).toBe("غير محدَّدة");
    expect(document.querySelector("[data-fee-unset]")).toBeTruthy();
    expect(document.body.textContent).toContain("بعد تحديد مصاريف التوصيل");
    // كتابة 0 = توصيل مجاني صريح.
    fireEvent.change(feeInput(), { target: { value: "0" } });
    expect(feeInput().value).toBe("0");
    expect(document.querySelector("[data-fee-unset]")).toBeNull();
    expect(document.body.textContent).toContain(formatMad(200));
    // مسح الحقل يرجعها «غير محدَّدة».
    fireEvent.change(feeInput(), { target: { value: "" } });
    expect(feeInput().value).toBe("");
    expect(document.querySelector("[data-fee-unset]")).toBeTruthy();
  });

  test("مصاريف 0 تبقى 0 (توصيل مجاني)، والمجموع = ثمن المنتجات", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={0} />);
    expect(feeInput().value).toBe("0");
    expect(document.querySelector("[data-fee-unset]")).toBeNull();
    expect(document.body.textContent).toContain(formatMad(200));
  });

  test("الطلب اليدوي (قيمة رقمية): مسح الحقل يعطي 0 كما كان", () => {
    render(<OrderLinesEditor initialLines={LINES} initialDeliveryFee={30} />);
    fireEvent.change(feeInput(), { target: { value: "" } });
    expect(feeInput().value).toBe("0");
  });

  test("نموذج تعديل الطلب يمرّر «غير محدَّدة» كما هي", () => {
    render(<OrderItemsEditForm orderId={7} lines={LINES} deliveryFee={null} lockedReason={null} />);
    fireEvent.click(screen.getByRole("button", { name: "تعديل محتوى الطلب" }));
    expect(feeInput().value).toBe("");
  });
});
