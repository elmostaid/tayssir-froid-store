/**
 * علامة «جلسة الإدارة مازالت جديدة» — كوكي صغيرة بلا أي سر (قيمتها "1").
 *
 * ## المشكلة التي تحلّها (مقيسة، 26 دجنبر – 2 يناير)
 *
 * `proxy.ts` دالة **منفصلة** تعمل في باريس، وكانت تُنفَّذ مع كل ضغطة وكل حفظ
 * فقط لتسأل Supabase «هل الجلسة صالحة؟» — ثم تسأله الصفحة نفسها السؤال نفسه.
 * الكلفة: 120–155ms لكل طلب، و1.29 ثانية حين تكون الدالة باردة (80 دخولاً في
 * أسبوع واحد).
 *
 * ## لماذا هذا لا يُضعف أي حماية
 *
 * `proxy` لم يكن يحمي شيئاً قط: مهمته الوحيدة كتابة كوكي الجلسة حين تتجدّد.
 * والحماية في `getAdminUser()` داخل كل صفحة وكل Server Action، وهي كما كانت:
 * تسأل Supabase Auth ثم جدول admin_profiles، وتفشل مغلقةً. من يزوّر هذه
 * العلامة لا يربح إلا أن جلسته هو لا تتجدّد.
 *
 * ## شرط السلامة الوحيد
 *
 * يجب أن تنتهي العلامة **قبل** أن يبدأ supabase-js تجديد التوكن (90 ثانية قبل
 * نهايته، EXPIRY_MARGIN_MS). وإلا لجدّدته الصفحة، وهي لا تستطيع كتابة الكوكي،
 * فيعود المتصفح بتوكن مستهلَك ويخرج المدير من حسابه.
 */
export const ADMIN_FRESH_COOKIE = "tf-admin-fresh";

/** 150 ثانية: هامش supabase-js (90) + أطول مدة معقولة لطلب واحد. */
export const ADMIN_FRESH_MARGIN_SECONDS = 150;

/** سقف احتياطي لو أُعطيت الجلسة عمراً أطول من المعتاد (ساعة). */
const ADMIN_FRESH_MAX_SECONDS = 60 * 60;

/** كم ثانية تعيش العلامة؛ صفر أو أقل = لا تُكتب. */
export function adminFreshSeconds(
  expiresAtSeconds: number | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!expiresAtSeconds) return 0;
  const left = Math.floor(expiresAtSeconds - nowMs / 1000) - ADMIN_FRESH_MARGIN_SECONDS;
  return Math.max(0, Math.min(left, ADMIN_FRESH_MAX_SECONDS));
}

type CookieSetter = (
  name: string,
  value: string,
  options: { path: string; maxAge: number; sameSite: "lax"; secure: boolean }
) => unknown;

/**
 * تكتب العلامة (أو تمسحها حين لا تبقى جلسة). ليست httpOnly عن قصد: لا سر
 * فيها، وشاشة الدخول الثابتة تتأكد منها لتتفادى أي دوران.
 */
export function writeAdminFreshCookie(
  set: CookieSetter,
  expiresAtSeconds: number | null | undefined
): void {
  const maxAge = adminFreshSeconds(expiresAtSeconds);
  set(ADMIN_FRESH_COOKIE, maxAge > 0 ? "1" : "", {
    path: "/",
    maxAge,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

/**
 * أسماء كوكي جلسة Supabase كما يكتبها @supabase/ssr: كاملة، أو مقسَّمة
 * فيكون أول جزء فيها `.0` دائماً.
 */
export function supabaseAuthCookieNames(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) return [];
  try {
    const base = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
    return [base, `${base}.0`];
  } catch {
    return [];
  }
}
