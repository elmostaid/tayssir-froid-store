import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { CartProvider } from "@/components/CartProvider";
import type { CartItem } from "@/lib/cart/types";

/**
 * تجربة الحد الأدنى في صفحة إتمام الطلب: بلا حد (الافتراضي) لا يتغير شيء؛
 * بحد مفعّل وسلة تحته، لا يُرسَل أي حفظ والزبون يرى المبلغ الناقص.
 * أحداث القياس (InitiateCheckout) لا تتغيّر في الحالتين.
 */

const trackInitiateCheckoutMock = vi.fn();
vi.mock("@/lib/pixel/fbq", () => ({
  trackInitiateCheckout: (...args: unknown[]) => trackInitiateCheckoutMock(...args),
  trackConfirmOnWhatsApp: vi.fn(),
}));
const fetchMock = vi.fn((url: string) =>
  Promise.resolve({
    ok: true,
    json: () => Promise.resolve(String(url).includes("/api/orders") ? { ok: true, publicReference: "R", orderNumber: "TF-1" } : {}),
  } as Response)
);
vi.stubGlobal("fetch", fetchMock);

const { CheckoutClient } = await import("@/components/CheckoutClient");

const ITEMS: CartItem[] = [
  { productId: 1, variantId: null, slug: "p", sku: "TF-1", name: "منتج", variantName: null, unitPrice: 75, minOrderQty: 1, qtyIncrement: 1, imageUrl: null, quantity: 2 },
];

function renderCheckout(minOrderMad: number | null) {
  return render(
    <CartProvider>
      <CheckoutClient whatsappNumber="+212600000000" storeName="Tayssir Froid" codEnabled minOrderMad={minOrderMad} />
    </CartProvider>
  );
}

beforeEach(() => window.localStorage.setItem("tayssir_cart_v1", JSON.stringify(ITEMS)));
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  fetchMock.mockClear();
  trackInitiateCheckoutMock.mockReset();
});

describe("الحد الأدنى في إتمام الطلب", () => {
  test("بلا حد: لا رسالة، والزر مفعّل", async () => {
    renderCheckout(null);
    const button = await screen.findByRole("button", { name: /إرسال الطلب/ });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/الحد الأدنى لطلب الموقع/)).toBeNull();
  });

  test("سلة 150 تحت حد 200: الرسالة بالمبلغ الناقص، والزر معطّل، ولا حفظ", async () => {
    renderCheckout(200);
    expect(await screen.findByText(/باقي لك 50 درهم/)).toBeTruthy();
    const button = screen.getByRole("button", { name: /إرسال الطلب/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(button.closest("form")!);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/orders"))).toBe(false));
    await waitFor(() => expect(trackInitiateCheckoutMock).toHaveBeenCalledTimes(1));
  });

  test("سلة فوق الحد: لا رسالة", async () => {
    renderCheckout(100);
    const button = await screen.findByRole("button", { name: /إرسال الطلب/ });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/الحد الأدنى لطلب الموقع/)).toBeNull();
  });
});
