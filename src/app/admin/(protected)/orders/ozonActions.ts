"use server";

import { revalidatePath } from "next/cache";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { getOzonClient } from "@/lib/ozon";
import { canCreateParcels, ozonMode } from "@/lib/ozon/config";
import { toCents } from "@/lib/ozon/codSplit";
import {
  cancelOzonShipment,
  createOzonShipment,
  refreshOzonTracking,
  retryFailedParcels,
  runShipment,
} from "@/lib/ozon/shipments";

/**
 * إجراءات OzonExpress من صفحة الطلبية. الإنشاء والمتابعة والإلغاء للمالك
 * وحده (طرد = تكلفة). تحديث التتبع متاح لكل حساب في اللوحة.
 *
 * لا إجراء هنا يغيّر حالة الطلبية أو مخزونها أو أرباحها.
 */

export type OzonActionState = { error: string | null; message: string | null; at: number | null };

const TRANSIENT = "تعذّر الاتصال بالخادم. لم يُرسَل شيء مكرّر — أعد المحاولة.";

async function requireOwnerClient() {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." } as const;
  if (!isOwnerAdmin(admin)) return { error: "إنشاء طرود OzonExpress مقصور على صاحب الحساب (Admin)." } as const;
  const mode = ozonMode();
  const client = getOzonClient(mode);
  if (!client || !canCreateParcels(mode)) return { error: "ربط OzonExpress غير مفعّل للإنشاء في هذه البيئة." } as const;
  return { admin, client } as const;
}

const done = (orderId: number, message: string): OzonActionState => {
  revalidatePath(`/admin/orders/${orderId}`);
  return { error: null, message, at: Date.now() };
};
const fail = (error: string): OzonActionState => ({ error, message: null, at: Date.now() });

export async function createOzonShipmentAction(_prev: OzonActionState, formData: FormData): Promise<OzonActionState> {
  const auth = await requireOwnerClient();
  if ("error" in auth) return fail(auth.error!);
  const orderId = Number(formData.get("orderId"));
  const cityId = Number(formData.get("cityId"));
  const parcelCount = Number(formData.get("parcelCount"));
  const codMode = formData.get("codMode") === "manual" ? "manual" : "equal";
  if (!Number.isInteger(orderId) || orderId <= 0) return fail("الطلبية غير موجودة.");
  if (!Number.isInteger(cityId) || cityId <= 0) return fail("اختر مدينة OzonExpress.");
  const amountsCents = codMode === "manual" ? formData.getAll("amount").map((v) => toCents(String(v).trim())) : undefined;
  try {
    const note = String(formData.get("note") ?? "");
    const r = await createOzonShipment({ orderId, cityId, parcelCount, codMode, amountsCents, note, actor: auth.admin.email }, auth.client);
    return r.ok ? done(orderId, r.summary.message) : fail(r.error);
  } catch (error) {
    console.error("createOzonShipmentAction", error);
    return fail(TRANSIENT);
  }
}

export async function continueOzonShipmentAction(orderId: number, shipmentId: number): Promise<OzonActionState> {
  const auth = await requireOwnerClient();
  if ("error" in auth) return fail(auth.error!);
  try {
    return done(orderId, (await runShipment(shipmentId, auth.client)).message);
  } catch (error) {
    console.error("continueOzonShipmentAction", error);
    return fail(TRANSIENT);
  }
}

export async function retryOzonFailedAction(orderId: number, shipmentId: number): Promise<OzonActionState> {
  const auth = await requireOwnerClient();
  if ("error" in auth) return fail(auth.error!);
  try {
    return done(orderId, (await retryFailedParcels(shipmentId, auth.client)).message);
  } catch (error) {
    console.error("retryOzonFailedAction", error);
    return fail(TRANSIENT);
  }
}

export async function cancelOzonShipmentAction(orderId: number, shipmentId: number, reason: string): Promise<OzonActionState> {
  const admin = await getAdminUser();
  if (!admin || !isOwnerAdmin(admin)) return fail("مقصور على صاحب الحساب (Admin).");
  const r = await cancelOzonShipment(shipmentId, admin.email, reason);
  return r.ok ? done(orderId, "أُلغي الربط. يمكنك إنشاء طرود جديدة.") : fail(r.error ?? "تعذّر الإلغاء.");
}

export async function refreshOzonTrackingAction(orderId: number, shipmentId: number): Promise<OzonActionState> {
  const admin = await getAdminUser();
  if (!admin) return fail("غير مصرَّح بهذا الإجراء.");
  const client = getOzonClient();
  if (!client) return fail("ربط OzonExpress غير مفعّل في هذه البيئة.");
  try {
    const r = await refreshOzonTracking(shipmentId, client);
    // الملخّص يظهر أصلاً في سطر «التتبع» — هنا تأكيد قصير فقط.
    return r.ok ? done(orderId, "✓ حُدّث التتبع.") : fail(r.message);
  } catch (error) {
    console.error("refreshOzonTrackingAction", error);
    return fail(TRANSIENT);
  }
}
