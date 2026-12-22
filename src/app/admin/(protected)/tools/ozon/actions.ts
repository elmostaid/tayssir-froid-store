"use server";

import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { getOzonClient } from "@/lib/ozon";
import { ozonMode } from "@/lib/ozon/config";
import { inspectParcel, TRACKING_INPUT_RE, type InspectResult } from "@/lib/ozon/inspect";

export type InspectState = { error: string | null; result: InspectResult | null; at: number | null };

/** قراءة فقط: لا إنشاء ولا تعديل، لا عند OzonExpress ولا في الطلبيات. */
export async function inspectOzonParcelAction(_prev: InspectState, formData: FormData): Promise<InspectState> {
  const admin = await getAdminUser();
  if (!admin || !isOwnerAdmin(admin)) return { error: "مقصور على صاحب الحساب (Admin).", result: null, at: Date.now() };
  const code = String(formData.get("trackingNumber") ?? "").trim().toUpperCase();
  if (!TRACKING_INPUT_RE.test(code)) return { error: "رقم تتبع غير صالح (حروف لاتينية وأرقام فقط).", result: null, at: Date.now() };
  const mode = ozonMode();
  const client = getOzonClient(mode);
  if (!client) {
    return {
      error: mode === "off" ? "ربط OzonExpress مطفأ (OZON_MODE=off)." : "مفاتيح OzonExpress غير مضبوطة في هذه البيئة.",
      result: null,
      at: Date.now(),
    };
  }
  try {
    return { error: null, result: await inspectParcel(code, client), at: Date.now() };
  } catch (error) {
    console.error("inspectOzonParcelAction", error);
    return { error: "تعذّر الفحص الآن. لم يتغيّر شيء — أعد المحاولة.", result: null, at: Date.now() };
  }
}
