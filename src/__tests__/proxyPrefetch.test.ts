import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

// عدّاد نداءات التجديد (getSession)، ومعه getUser: لم يعد الوسيط يسأل عن صحة
// الجلسة إطلاقاً — ذلك عمل getAdminUser() في كل صفحة.
type FakeSession = { expires_at: number } | null;
const getSession = vi.hoisted(() =>
  vi.fn(async (): Promise<{ data: { session: FakeSession } }> => ({ data: { session: null } }))
);
const getUser = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getSession, getUser } }),
}));

import { proxy } from "@/proxy";

beforeEach(() => {
  getSession.mockClear();
  getUser.mockClear();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
});

function request(headers: Record<string, string> = {}) {
  return new NextRequest("https://tayssirfroid.com/admin/orders", { headers });
}

describe("proxy — تجديد الجلسة بلا ضجيج", () => {
  /**
   * العطل الذي يحرسه هذا الاختبار: موجّه Next يجلب مسبقاً كل `<Link>` يدخل
   * الشاشة. وفي لوحة الطلبات ذلك يعني طلب `.rsc` لكل صفّ — وكل واحد منها
   * كان يُنفِّذ auth.getUser()، أي طلب HTTP خارجي حقيقي نحو Supabase.
   * القياس على نسخة مبنيّة: 50 نداءً من فتح اللائحة وحدها.
   */
  test("الجلب المسبق لا يُطلق أي نداء مصادقة", async () => {
    await proxy(request({ "next-router-prefetch": "1" }));
    await proxy(request({ purpose: "prefetch" }));
    await proxy(request({ "x-purpose": "prefetch" }));

    expect(getSession).not.toHaveBeenCalled();
  });

  /**
   * والوجه الآخر، وهو الأهم: التنقّل الحقيقي **يجب** أن يبقى يُجدِّد.
   * هذا الموضع هو الوحيد القادر على كتابة كوكي الجلسة المُجدَّدة (انظر
   * lib/supabase/server.ts: setAll داخل try/catch لأن Server Component لا
   * يستطيع ضبط كوكي). فلو سكت هنا أيضاً، لانتهت صلاحية التوكن ولخرج المدير
   * من حسابه دورياً.
   */
  test("التنقّل الحقيقي يُجدِّد الجلسة كالعادة", async () => {
    await proxy(request());
    expect(getSession).toHaveBeenCalledTimes(1);

    // طلب RSC ناتج عن نقرة فعلية (بلا ترويسة prefetch) تنقّلٌ حقيقي أيضاً.
    await proxy(request({ rsc: "1" }));
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  test("لا يُكرّر سؤال «هل الجلسة صالحة؟» الذي تطرحه الصفحة نفسها", async () => {
    await proxy(request());
    expect(getUser).not.toHaveBeenCalled();
  });

  test("جلسة صالحة: يكتب علامة الحداثة فلا يُنفَّذ الوسيط في الطلب الموالي", async () => {
    getSession.mockResolvedValueOnce({
      data: { session: { expires_at: Math.floor(Date.now() / 1000) + 3600 } },
    });
    const cookie = (await proxy(request())).cookies.get("tf-admin-fresh");
    expect(cookie?.value).toBe("1");
    expect(cookie?.maxAge).toBeGreaterThan(3400);
    expect(cookie?.maxAge).toBeLessThanOrEqual(3450);
  });

  test("بلا جلسة: لا علامة", async () => {
    expect((await proxy(request())).cookies.get("tf-admin-fresh")).toBeUndefined();
  });

  test("بلا تهيئة Supabase لا يقع أي نداء إطلاقاً", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    await proxy(request());

    expect(getSession).not.toHaveBeenCalled();
  });

  // الحماية الحقيقية ليست هنا أصلاً: فشل التجديد لا يجوز أن يُسقط الطلب،
  // لأن getAdminUser() هي التي تفحص الجلسة وجدول admin_profiles وتفشل
  // مغلقةً في كل صفحة وكل Server Action.
  test("فشل التجديد لا يكسر الطلب", async () => {
    getSession.mockRejectedValueOnce(new Error("Supabase Auth غير متاح"));

    const response = await proxy(request());

    expect(response).toBeDefined();
    expect(response.status).toBe(200);
  });
});
