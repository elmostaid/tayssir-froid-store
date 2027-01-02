import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const route = vi.hoisted(() => ({ pathname: "/admin/orders", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useSearchParams: () => new URLSearchParams(route.search),
}));

import {
  AdminNavigationOverlay,
  leavesForAdminPage,
} from "@/components/admin/AdminNavigationOverlay";

beforeEach(() => {
  vi.useFakeTimers();
  route.pathname = "/admin/orders";
  window.history.replaceState(null, "", "/admin/orders");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
// jsdom لا يتنقّل: نمنع الفعل الافتراضي كما يفعل next/link.
const hold = (event: React.SyntheticEvent) => event.preventDefault();
// روابط حقيقية عن قصد: المستمع يعمل على مستوى المستند، لا على next/link.
/* eslint-disable @next/next/no-html-link-for-pages */
const ui = (
  <>
    <AdminNavigationOverlay />
    <a href="/admin/products" onClick={hold}>المنتجات</a>
    <a href="/admin/orders" onClick={hold}>نفس الصفحة</a>
    <a href="/admin/orders/5/picking-slip.pdf" onClick={hold}>PDF</a>
    <a href="/admin/orders/5" target="_blank" onClick={hold}>نافذة</a>
    <form action="/admin/products" method="get"><button>فلترة</button></form>
  </>
);
/* eslint-enable @next/next/no-html-link-for-pages */

describe("جواب فوري على الضغطة داخل اللوحة", () => {
  test("تظهر بعد 180ms، وتختفي حين تصل الصفحة", () => {
    const { rerender } = render(ui);
    fireEvent.click(screen.getByText("المنتجات"));
    tick(100);
    expect(screen.queryByRole("status")).toBeNull();
    tick(100);
    expect(screen.getByRole("status").textContent).toContain("جاري التحميل");

    route.pathname = "/admin/products";
    rerender(<>{ui}</>);
    rerender(ui);
    tick(0);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("الفلترة (نموذج GET) تُظهرها أيضاً", () => {
    render(ui);
    fireEvent.submit(screen.getByText("فلترة").closest("form")!);
    tick(200);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  test.each(["نفس الصفحة", "PDF", "نافذة"])("لا تظهر مع «%s»", (label) => {
    render(ui);
    fireEvent.click(screen.getByText(label));
    tick(1000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("لا تبقى عالقة لو أُلغي التنقّل", () => {
    render(ui);
    fireEvent.click(screen.getByText("المنتجات"));
    tick(13000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("رابط خارج الإدارة أو خارج الموقع لا يُحسب", () => {
    const here = new URL("https://x.test/admin/orders");
    expect(leavesForAdminPage(new URL("https://x.test/"), here)).toBe(false);
    expect(leavesForAdminPage(new URL("https://wa.me/1"), here)).toBe(false);
    expect(leavesForAdminPage(new URL("https://x.test/admin/orders?page=2"), here)).toBe(true);
  });
});
