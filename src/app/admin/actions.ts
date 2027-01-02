"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { writeAdminFreshCookie } from "@/lib/auth/sessionFreshness";

export async function signOutAdmin() {
  if (isSupabaseConfigured()) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
    const cookieStore = await cookies();
    writeAdminFreshCookie((name, value, options) => cookieStore.set(name, value, options), null);
  }
  redirect("/admin/login");
}
