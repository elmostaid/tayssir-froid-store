import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { CartProvider } from "@/components/CartProvider";
import { CartQuestionWhatsAppLink } from "@/components/CartQuestionWhatsAppLink";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/track", () => ({ trackAnalyticsEvent: track }));
const fetchMock = vi.fn(() => Promise.resolve(new Response("{}")));

const CART_ITEM = {
  productId: 51, variantId: null, slug: "gas-r410", sku: "TF-GAS-001", name: "غاز تبريد R410A",
  variantName: null, unitPrice: 1200, minOrderQty: 1, qtyIncrement: 1, imageUrl: null, quantity: 2,
};

beforeEach(() => {
  track.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.setItem("tayssir_cart_v1", JSON.stringify([CART_ITEM]));
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const LABEL = "عندك سؤال على هاد المنتجات؟ راسلنا على واتساب";
function renderLink() {
  return render(
    <CartProvider>
      <CartQuestionWhatsAppLink whatsappNumber="+212722083458" storeName="Tayssir Froid" label={LABEL} />
    </CartProvider>
  );
}

/** قرار المالك (2026-12-01): السؤال كيفتح واتساب مباشرة — بلا هاتف وبلا تسجيل طلبية. */
describe("CartQuestionWhatsAppLink", () => {
  test("رابط واتساب مباشر برسالة سؤال فيها المنتجات، بلا مرجع طلبية", async () => {
    renderLink();
    const link = await screen.findByRole("link", { name: LABEL });
    const text = new URL(link.getAttribute("href")!).searchParams.get("text")!;
    expect(link.getAttribute("href")).toContain("api.whatsapp.com/send");
    expect(text).toContain("عندي سؤال");
    expect(text).toContain("غاز تبريد R410A");
    expect(text).not.toMatch(/W-[0-9A-F]{8}/);
    expect(text).not.toContain("بغيت نكمل");
  });

  test("الضغط: بلا خانة هاتف، بلا تسجيل طلبية، والحدث الداخلي كما كان", async () => {
    renderLink();
    const link = await screen.findByRole("link", { name: LABEL });
    link.click();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith("whatsapp_from_cart", { cartValue: 2400 });
  });

  test("ما كيبانش إلا كانت السلة خاوية", async () => {
    window.localStorage.clear();
    renderLink();
    await waitFor(() => expect(screen.queryByRole("link")).toBeNull());
  });
});
