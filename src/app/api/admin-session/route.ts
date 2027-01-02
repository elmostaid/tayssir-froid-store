import { NextResponse } from "next/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { writeAdminFreshCookie } from "@/lib/auth/sessionFreshness";

export const dynamic = "force-dynamic";

/**
 * يُجدِّد جلسة الإدارة ويكتب كوكيزها — تستدعيه شاشة التحميل الثابتة
 * (public/admin-resume.html) في أول دخول بعد الخمول.
 *
 * لا يمنح أي صلاحية ولا يُرجع أي بيانات: يعمل على كوكي صاحب الطلب وحدها،
 * وجوابه «كاينة جلسة / ما كايناش». والصفحة المفتوحة بعده تتحقق بنفسها من
 * Supabase Auth ومن admin_profiles عبر getAdminUser() كما كانت دائماً.
 */
export async function POST() {
  const reply = (state: "ready" | "signed-out" | "retry") =>
    NextResponse.json({ state }, { headers: { "Cache-Control": "private, no-store" } });

  if (!isSupabaseConfigured()) return reply("signed-out");

  try {
    const supabase = await createSupabaseServerClient();
    // getSession تُجدِّد التوكن إن انتهى، وتكتب الكوكي (هذا Route Handler).
    const { data, error } = await supabase.auth.getSession();
    if (!data.session) {
      // عطل شبكة نحو Supabase ليس خروجاً من الحساب: لا نطرد المدير بسببه.
      return reply(error?.name === "AuthRetryableFetchError" ? "retry" : "signed-out");
    }
    const response = reply("ready");
    writeAdminFreshCookie(
      (name, value, options) => response.cookies.set(name, value, options),
      data.session.expires_at
    );
    return response;
  } catch (error) {
    console.error("admin-session: تعذّر تجديد جلسة الإدارة", error);
    return reply("retry");
  }
}
