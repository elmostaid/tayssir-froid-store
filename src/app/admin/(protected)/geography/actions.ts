"use server";

import { revalidatePath } from "next/cache";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { decidePlace } from "@/lib/crm/mutations";

export type GeoActionState = { error: string | null; savedAt?: number };

/**
 * قرار المراجعة اليدوية لكتابة مدينة. يُحفظ في place_aliases فقط؛
 * orders.customer_city لا يُلمس أبداً.
 */
export async function decidePlaceAction(_prev: GeoActionState, formData: FormData): Promise<GeoActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  if (!isOwnerAdmin(admin)) return { error: "مراجعة المناطق مقصورة على صاحب الحساب." };
  const raw = String(formData.get("raw") ?? "");
  const choice = String(formData.get("choice") ?? "");
  const decision =
    choice === "__unknown"
      ? ({ kind: "unknown" } as const)
      : choice === "__clear"
        ? ({ kind: "clear" } as const)
        : ({ kind: "confirm", placeCode: choice } as const);
  if (decision.kind === "confirm" && !choice) return { error: "اختر مكاناً." };
  const result = await decidePlace(raw, decision, admin.email);
  if (!result.ok) return { error: result.error };
  revalidatePath("/admin/geography", "layout");
  revalidatePath("/admin/customers", "layout");
  return { error: null, savedAt: Date.now() };
}
