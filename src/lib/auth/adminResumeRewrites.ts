import { ADMIN_FRESH_COOKIE, supabaseAuthCookieNames } from "./sessionFreshness";

/** الملف الثابت الذي يعرض شاشة التحميل ويُجدِّد الجلسة (public/). */
export const ADMIN_RESUME_PAGE = "/admin-resume.html";

/**
 * روابط إدارية ليست صفحات (PDF، تيكيتات، ملفات، رفع): لا تُعرض عليها شاشة
 * تحميل أبداً، ويبقى `proxy` هو من يُجدِّد جلستها كما كان.
 * اختبار adminResume.test.ts يعدّ كل مسارات المشروع ويتأكد أن لا شيء ناقص.
 */
export const ADMIN_NON_PAGE_SUFFIXES = [
  "picking-slip\\.pdf",
  "ozon-labels",
  "print",
  "file",
  "upload",
] as const;

const PAGE_SOURCE = `/admin/:path((?!login$|.*/(?:${ADMIN_NON_PAGE_SUFFIXES.join("|")})$).*)`;

type Condition =
  | { type: "cookie" | "header"; key: string; value?: string };

export type AdminResumeRewrite = {
  source: string;
  destination: string;
  has: Condition[];
  missing: Condition[];
};

/**
 * أول دخول بعد الخمول: بدل شاشة بيضاء ريثما تُقلع الدوال، يُقدَّم ملف ثابت من
 * CDN فوراً بشاشة التحميل، فيُجدِّد الجلسة ثم يفتح نفس الرابط.
 *
 * تنطبق فقط حين تجتمع: تنقّل متصفح حقيقي (يقبل HTML) + جلسة إدارة موجودة +
 * علامة الحداثة غائبة. زائر بلا جلسة يمرّ كما كان ويُحوَّل إلى الدخول، وإرسال
 * نموذج (له content-type) لا يُعترَض أبداً.
 */
export function adminResumeRewrites(supabaseUrl: string | undefined): AdminResumeRewrite[] {
  return supabaseAuthCookieNames(supabaseUrl).flatMap((cookie) =>
    ["/admin", PAGE_SOURCE].map((source) => ({
      source,
      destination: ADMIN_RESUME_PAGE,
      has: [
        { type: "cookie" as const, key: cookie },
        { type: "header" as const, key: "accept", value: ".*text/html.*" },
      ],
      missing: [
        { type: "cookie" as const, key: ADMIN_FRESH_COOKIE },
        { type: "header" as const, key: "content-type" },
      ],
    }))
  );
}
