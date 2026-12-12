"use server";

import { revalidatePath } from "next/cache";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { phoneKeyFromToken } from "@/lib/crm/customerToken";
import {
  logContact,
  saveCrmRules,
  saveCustomerProfile,
  setOpportunityState,
  snoozeOpportunity,
} from "@/lib/crm/mutations";
import { CRM_RULE_KEYS } from "@/lib/crm/rules";
import { addDays, casablancaToday } from "@/lib/crm/facts";

/**
 * إجراءات الإدارة التجارية — صاحب الحساب وحده، والتحقق في الخادم داخل كل
 * إجراء (الإجراء يُستدعى بطلب POST مباشر، لا عبر الواجهة فقط).
 *
 * لا إجراء هنا يرسل رسالة لزبون: كلها تسجّل ما فعله إنسان.
 */

export type CrmActionState = { error: string | null; savedAt?: number };

async function requireOwner(): Promise<{ email: string } | { error: string }> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  if (!isOwnerAdmin(admin)) return { error: "الإدارة التجارية مقصورة على صاحب الحساب." };
  return { email: admin.email };
}

function keyFrom(formData: FormData): string | null {
  return phoneKeyFromToken(String(formData.get("customer") ?? ""));
}

function refresh() {
  revalidatePath("/admin/customers", "layout");
  revalidatePath("/admin/opportunities");
}

export async function saveCustomerProfileAction(_prev: CrmActionState, formData: FormData): Promise<CrmActionState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };
  const key = keyFrom(formData);
  if (!key) return { error: "رابط الزبون غير صالح." };
  const vip = String(formData.get("vip") ?? "auto");
  const result = await saveCustomerProfile(
    {
      phoneKey: key,
      customerType: String(formData.get("customerType") ?? "unknown"),
      vipOverride: vip === "yes" ? true : vip === "no" ? false : null,
      notes: String(formData.get("notes") ?? ""),
      doNotContact: formData.get("doNotContact") === "on",
    },
    auth.email
  );
  if (!result.ok) return { error: result.error };
  refresh();
  return { error: null, savedAt: Date.now() };
}

export async function logContactAction(_prev: CrmActionState, formData: FormData): Promise<CrmActionState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };
  const key = keyFrom(formData);
  if (!key) return { error: "رابط الزبون غير صالح." };
  const preset = String(formData.get("followUpPreset") ?? "");
  const today = casablancaToday();
  const followUp = /^\d+$/.test(preset) ? addDays(today, Number(preset)) : String(formData.get("nextFollowUpOn") ?? "") || null;
  const result = await logContact(
    {
      phoneKey: key,
      channel: String(formData.get("channel") ?? ""),
      outcome: String(formData.get("outcome") ?? ""),
      note: String(formData.get("note") ?? ""),
      nextFollowUpOn: followUp,
    },
    auth.email,
    today
  );
  if (!result.ok) return { error: result.error };
  refresh();
  return { error: null, savedAt: Date.now() };
}

export async function snoozeOpportunityAction(_prev: CrmActionState, formData: FormData): Promise<CrmActionState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };
  const key = keyFrom(formData);
  if (!key) return { error: "رابط الزبون غير صالح." };
  const days = Number(formData.get("days"));
  const today = casablancaToday();
  const until = Number.isInteger(days) && days > 0 ? addDays(today, days) : String(formData.get("until") ?? "");
  const result = await snoozeOpportunity(key, until, auth.email, today);
  if (!result.ok) return { error: result.error };
  refresh();
  return { error: null, savedAt: Date.now() };
}

export async function setOpportunityStateAction(_prev: CrmActionState, formData: FormData): Promise<CrmActionState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };
  const key = keyFrom(formData);
  if (!key) return { error: "رابط الزبون غير صالح." };
  const kind = formData.get("kind") === "reopen" ? "reopen" : "close";
  const result = await setOpportunityState(key, kind, String(formData.get("note") ?? ""), auth.email);
  if (!result.ok) return { error: result.error };
  refresh();
  return { error: null, savedAt: Date.now() };
}

export async function saveCrmRulesAction(_prev: CrmActionState, formData: FormData): Promise<CrmActionState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };
  const input = Object.fromEntries(CRM_RULE_KEYS.map((k) => [k, String(formData.get(k) ?? "").replace(",", ".")]));
  const result = await saveCrmRules(input);
  if (!result.ok) return { error: result.error };
  refresh();
  revalidatePath("/admin/geography", "layout");
  return { error: null, savedAt: Date.now() };
}
