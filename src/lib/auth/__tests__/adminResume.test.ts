// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  unstable_doesMiddlewareMatch as doesProxyMatch,
  unstable_getResponseFromNextConfig as responseFromConfig,
  getRewrittenUrl,
} from "next/experimental/testing/server";
import { config } from "@/proxy";
import { ADMIN_RESUME_PAGE, adminResumeRewrites } from "@/lib/auth/adminResumeRewrites";
import { renderAdminResumePage } from "@/lib/auth/adminResumePage";
import {
  ADMIN_FRESH_COOKIE,
  ADMIN_FRESH_MARGIN_SECONDS,
  adminFreshSeconds,
  supabaseAuthCookieNames,
} from "@/lib/auth/sessionFreshness";

const SUPABASE_URL = "https://abcref.supabase.co";
const SESSION = { "sb-abcref-auth-token.0": "x" };
const FRESH = { [ADMIN_FRESH_COOKIE]: "1" };
const HTML = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
const nextConfig = {
  async rewrites() {
    return { beforeFiles: adminResumeRewrites(SUPABASE_URL), afterFiles: [], fallback: [] };
  },
};

type Ask = { headers?: Record<string, string>; cookies?: Record<string, string> };
const proxyRuns = (path: string, ask: Ask = {}) =>
  doesProxyMatch({ config, nextConfig, url: `https://x.test${path}`, ...ask });
const showsLoader = async (path: string, ask: Ask = {}) => {
  const url = getRewrittenUrl(
    await responseFromConfig({ url: `https://x.test${path}`, nextConfig, ...ask })
  );
  return url !== null && new URL(url).pathname === ADMIN_RESUME_PAGE;
};

/** كل مسارات الإدارة من القرص، حتى لا تُنسى صفحة تُضاف لاحقاً. */
function adminRoutes(dir = "src/app/admin", url = "/admin"): { url: string; page: boolean }[] {
  return readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") return [];
      const segment = entry.name.startsWith("(") ? "" : `/${entry.name.replace(/^\[.*\]$/, "12")}`;
      return adminRoutes(`${dir}/${entry.name}`, url + segment);
    }
    if (entry.name === "page.tsx") return [{ url, page: true }];
    return entry.name === "route.ts" ? [{ url, page: false }] : [];
  });
}
const routes = adminRoutes();
const pages = routes.filter((r) => r.page && r.url !== "/admin/login").map((r) => r.url);
const files = routes.filter((r) => !r.page).map((r) => r.url);

describe("أول دخول بعد الخمول — شاشة التحميل الثابتة", () => {
  test("الجرد وجد الصفحات والملفات فعلاً", () => {
    expect(pages.length).toBeGreaterThanOrEqual(27);
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  test("كل صفحة إدارة تعرضها حين تكون الجلسة قديمة، ولا يُقلع الوسيط", async () => {
    for (const path of pages) {
      const ask = { headers: HTML, cookies: SESSION };
      expect(await showsLoader(path, ask), path).toBe(true);
      expect(proxyRuns(path, ask), path).toBe(false);
    }
  });

  test("الفلاتر (query) لا تمنعها", async () => {
    expect(await showsLoader("/admin/products?q=&category=15&status=", { headers: HTML, cookies: SESSION })).toBe(true);
  });

  test("جلسة حديثة: لا شاشة ثابتة ولا وسيط — الصفحة مباشرة", async () => {
    for (const path of [...pages, ...files]) {
      const ask = { headers: HTML, cookies: { ...SESSION, ...FRESH } };
      expect(await showsLoader(path, ask), path).toBe(false);
      expect(proxyRuns(path, ask), path).toBe(false);
    }
  });

  test("زائر بلا جلسة يصل إلى حماية الصفحة نفسها، لا إلى شاشة التحميل", async () => {
    for (const path of pages) {
      expect(await showsLoader(path, { headers: HTML }), path).toBe(false);
      expect(await showsLoader(path, { headers: HTML, cookies: FRESH }), path).toBe(false);
    }
  });

  test("صفحة الدخول لا تُعترَض أبداً (وإلا دوران)", async () => {
    expect(await showsLoader("/admin/login", { headers: HTML, cookies: SESSION })).toBe(false);
  });

  test("PDF والتيكيتات والملفات: لا شاشة، والوسيط يُجدِّد كما كان", async () => {
    for (const path of files) {
      const ask = { headers: HTML, cookies: SESSION };
      expect(await showsLoader(path, ask), path).toBe(false);
      expect(proxyRuns(path, ask), path).toBe(true);
    }
  });

  test("تنقّل داخلي وServer Action وإرسال نموذج بجلسة قديمة: الوسيط يُجدِّد", async () => {
    const asks: Record<string, string>[] = [
      { accept: "*/*", rsc: "1" },
      { accept: "text/x-component", "content-type": "text/plain" },
      { ...HTML, "content-type": "multipart/form-data; boundary=x" },
    ];
    for (const headers of asks) {
      expect(proxyRuns("/admin/orders/12", { headers, cookies: SESSION })).toBe(true);
      expect(await showsLoader("/admin/orders/12", { headers, cookies: SESSION })).toBe(false);
    }
  });

  /** كل طلب بجلسة قديمة يجب أن يُجدِّده طرف واحد بالضبط — وإلا ضاع التوكن. */
  test("لا ثغرة بين الاثنين: واحد منهما دائماً يتكفّل", async () => {
    for (const path of [...pages, ...files]) {
      for (const headers of [HTML, { accept: "*/*" }, { ...HTML, "content-type": "a/b" }]) {
        const ask = { headers, cookies: SESSION };
        const handled = Number(await showsLoader(path, ask)) + Number(proxyRuns(path, ask));
        expect(handled, `${path} ${JSON.stringify(headers)}`).toBe(1);
      }
    }
  });

  test("صفحات الزبناء لا تتأثر إطلاقاً", async () => {
    for (const path of ["/", "/washing-machines", "/administration", "/api/orders", "/category/a"]) {
      expect(await showsLoader(path, { headers: HTML, cookies: SESSION }), path).toBe(false);
      expect(proxyRuns(path, { headers: HTML, cookies: SESSION }), path).toBe(false);
    }
  });
});

describe("علامة الحداثة", () => {
  test("تنتهي قبل هامش تجديد supabase-js (90 ثانية)", () => {
    expect(ADMIN_FRESH_MARGIN_SECONDS).toBeGreaterThan(90);
    const now = 1_000_000_000_000;
    expect(adminFreshSeconds(now / 1000 + 3600, now)).toBe(3600 - ADMIN_FRESH_MARGIN_SECONDS);
    expect(adminFreshSeconds(now / 1000 + 100, now)).toBe(0);
    expect(adminFreshSeconds(now / 1000 + 999_999, now)).toBe(3600);
    expect(adminFreshSeconds(null, now)).toBe(0);
  });

  test("أسماء كوكي الجلسة من رابط المشروع، وبلا رابط لا قاعدة", () => {
    expect(supabaseAuthCookieNames(SUPABASE_URL)).toEqual([
      "sb-abcref-auth-token",
      "sb-abcref-auth-token.0",
    ]);
    expect(adminResumeRewrites(undefined)).toEqual([]);
    expect(adminResumeRewrites("ليس رابطاً")).toEqual([]);
  });

  test("الوسيط يستعمل نفس اسم العلامة", () => {
    for (const rule of config.matcher) {
      expect(rule.missing[0]).toEqual({ type: "cookie", key: ADMIN_FRESH_COOKIE });
    }
  });
});

test("الملف الثابت مطابق لمولّده (npx tsx scripts/gen-admin-resume-page.mts)", () => {
  const html = readFileSync(join(process.cwd(), "public/admin-resume.html"), "utf8");
  expect(html).toBe(renderAdminResumePage());
  expect(html.length).toBeLessThan(6000);
  // لا موارد خارجية: تظهر كاملة من أول جواب.
  expect(html).not.toMatch(/<img|<link|src=/);
});

test("طلب إيقاظ الخادم بلا كوكيز، فلا يحمل جلسة ولا يستهلك توكن التجديد", async () => {
  expect(renderAdminResumePage()).toContain('fetch(location.href,{credentials:"omit",redirect:"manual"');
  // بلا كوكيز لا تُعيده القاعدة إلى الملف الثابت، ولا يُقلع الوسيط: يصل الصفحة.
  const ask = { headers: { accept: "text/html" } };
  expect(await showsLoader("/admin/products", ask)).toBe(false);
  expect(proxyRuns("/admin/products", ask)).toBe(false);
});
