import { beforeEach, describe, expect, test, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/config", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getSession } }),
}));

import { POST } from "@/app/api/admin-session/route";

beforeEach(() => {
  getSession.mockReset();
});

async function call() {
  const response = await POST();
  return { body: await response.json(), response, cookie: response.cookies.get("tf-admin-fresh") };
}

describe("POST /api/admin-session", () => {
  test("جلسة صالحة: علامة حداثة، بلا أي بيانات عن المستخدم", async () => {
    getSession.mockResolvedValue({
      data: {
        session: {
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          access_token: "secret",
          user: { email: "a@b.c" },
        },
      },
      error: null,
    });
    const { body, response, cookie } = await call();
    expect(body).toEqual({ state: "ready" });
    expect(cookie?.value).toBe("1");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  test("توكن مرفوض: خروج، بلا علامة", async () => {
    getSession.mockResolvedValue({
      data: { session: null },
      error: { name: "AuthApiError", status: 400 },
    });
    const { body, cookie } = await call();
    expect(body).toEqual({ state: "signed-out" });
    expect(cookie).toBeUndefined();
  });

  test("عطل في Supabase لا يُخرج المدير من حسابه", async () => {
    getSession.mockResolvedValue({
      data: { session: null },
      error: { name: "AuthRetryableFetchError", status: 503 },
    });
    expect((await call()).body).toEqual({ state: "retry" });

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    getSession.mockRejectedValue(new Error("timeout"));
    expect((await call()).body).toEqual({ state: "retry" });
    error.mockRestore();
  });
});
