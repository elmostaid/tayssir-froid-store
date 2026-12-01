import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { CartProvider } from "@/components/CartProvider";
import { CartWhatsAppButton } from "@/components/CartWhatsAppButton";

// buildWhatsAppLink يُرمّز المسافات كـ"+" (صيغة application/x-www-form-urlencoded
// التي يفهمها واتساب)، وdecodeURIComponent وحده لا يعكسها.
function messageOf(link: Element): string {
  return decodeURIComponent(link.getAttribute("href") ?? "").replace(/\+/g, " ");
}

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/track", () => ({ trackAnalyticsEvent: track }));

const attribution = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/attribution/capture", () => ({
  getOrderAttribution: () => attribution.current,
}));

const CART_ITEM = {
  productId: 51,
  variantId: null,
  slug: "gas-r410",
  sku: "TF-GAS-001",
  name: "غاز تبريد R410A",
  variantName: null,
  unitPrice: 1200,
  minOrderQty: 1,
  qtyIncrement: 1,
  imageUrl: null,
  quantity: 2,
};

const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ ok: true }))));

beforeEach(() => {
  track.mockClear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  attribution.current = null;
  window.localStorage.setItem("tayssir_cart_v1", JSON.stringify([CART_ITEM]));
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function renderButton() {
  return render(
    <CartProvider>
      <CartWhatsAppButton
        whatsappNumber="+212722083458"
        storeName="Tayssir Froid"
      />
    </CartProvider>
  );
}

/**
 * الطريق الثاني إلى الطلب — بلا نموذج، ولكن بخانة هاتف وحدة إجبارية
 * (2026-12-01): بلاها، سلات كثيرة بقات بلا حتى وسيلة تواصل.
 *
 * ما يهمّ: أن يحمل الرابط الطلبية فعلاً، أن الهاتف إجباري وصحيح، أن السلة
 * تُسجَّل مع الهاتف قبل فتح واتساب، أن الضغط يُسجَّل حدثاً مستقلاً مرة واحدة،
 * وألّا يظهر الزر أصلاً حين لا توجد سلة.
 */
async function openPhoneStep() {
  const button = await screen.findByRole("button", { name: /أكمل الطلب عبر واتساب/ });
  fireEvent.click(button);
  const input = await screen.findByLabelText("رقم الهاتف");
  const link = screen.getByRole("link", { name: /فتح واتساب/ });
  return { input: input as HTMLInputElement, link };
}

const leadCalls = () =>
  fetchMock.mock.calls
    .filter((call) => (call as unknown[])[0] === "/api/whatsapp-leads")
    .map((call) => JSON.parse(String(((call as unknown[])[1] as RequestInit).body)));

describe("CartWhatsAppButton", () => {
  test("يبني رابط واتساب من محتوى السلة", async () => {
    renderButton();
    const { link } = await openPhoneStep();
    const href = messageOf(link);

    expect(href).toContain("api.whatsapp.com/send");
    expect(href).toContain("212722083458");
    expect(href).toContain("غاز تبريد R410A");
    expect(href).toContain("× 2");
    expect(href).toMatch(/المرجع: W-[0-9A-F]{8}/);
  });

  test("الزر وحدو ما كيفتحش واتساب: كيطلب الهاتف أولاً، وبلا حدث", async () => {
    renderButton();
    await openPhoneStep();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(track).not.toHaveBeenCalled();
    expect(leadCalls()).toHaveLength(0);
  });

  test("رقم غالط: واتساب ما كيتفتحش، رسالة خطأ، وما كيتسجل والو", async () => {
    renderButton();
    const { input, link } = await openPhoneStep();
    fireEvent.change(input, { target: { value: "0812" } });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toMatch(/رقم الهاتف غير صحيح/);
    expect(track).not.toHaveBeenCalled();
    expect(leadCalls()).toHaveLength(0);
  });

  test("رقم صحيح: السلة كتتسجل مع الهاتف قبل الضغط، والرقم فالرسالة", async () => {
    renderButton();
    const { input } = await openPhoneStep();
    fireEvent.change(input, { target: { value: "06 12 34 56 78" } });

    // التسجيل المسبق: بلا ما يضغط الزبون على واتساب.
    await waitFor(() => expect(leadCalls()).toHaveLength(1), { timeout: 2000 });
    const [body] = leadCalls();
    expect(body.customerPhone).toBe("0612345678");
    expect(body.cartItems).toEqual([{ productId: 51, variantId: null, quantity: 2 }]);
    expect(body.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);

    const link = screen.getByRole("link", { name: /فتح واتساب/ });
    expect(messageOf(link)).toContain("الهاتف: 0612345678");
  });

  test("الضغط على واتساب: حدث whatsapp_from_cart مرة وحدة، تسجيل بنفس المفتاح، والرقم محفوظ فالمتصفح", async () => {
    renderButton();
    const { input, link } = await openPhoneStep();
    fireEvent.change(input, { target: { value: "0612345678" } });
    link.click();
    link.click(); // ضغطة مزدوجة

    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("whatsapp_from_cart", { cartValue: 2400 });
    const keys = new Set(leadCalls().map((b) => b.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(leadCalls().every((b) => b.customerPhone === "0612345678")).toBe(true);
    expect(window.localStorage.getItem("tf_customer_phone_v1")).toBe("0612345678");
  });

  test("الرقم المحفوظ فالمتصفح كيتعمّر وحدو", async () => {
    window.localStorage.setItem("tf_customer_phone_v1", "0712345678");
    renderButton();
    const { input } = await openPhoneStep();
    expect(input.value).toBe("0712345678");
  });

  test("يكتب المصدر في الرسالة حين تكون النسبة معروفة", async () => {
    attribution.current = {
      last: { utmSource: "facebook", utmMedium: "cpc", referrerHost: "facebook.com" },
    };
    renderButton();
    const { link } = await openPhoneStep();
    expect(messageOf(link)).toContain("المصدر: facebook / cpc");
  });

  test("لا يحمل مُعرّف النقرة إلى المحادثة", async () => {
    attribution.current = {
      last: { utmSource: "facebook", utmMedium: "cpc", clickId: "fb.1.xyz", referrerHost: "facebook.com" },
    };
    renderButton();
    const { link } = await openPhoneStep();
    expect(messageOf(link)).not.toContain("fb.1.xyz");
  });

  test("لا يظهر إطلاقاً حين تكون السلة فارغة", async () => {
    window.localStorage.clear();
    renderButton();

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /واتساب/ })).toBeNull();
      expect(screen.queryByRole("link", { name: /واتساب/ })).toBeNull();
    });
  });
});
