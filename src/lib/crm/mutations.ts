import "server-only";
import { sql } from "@/lib/db";
import { isPhoneKey } from "@/lib/crm/phoneKey";
import { CRM_RULE_KEYS, validateCrmRules } from "@/lib/crm/rules";
import { addDays, casablancaToday } from "@/lib/crm/facts";
import { placeByCode, rawPlaceKey } from "@/lib/geo/places";

/**
 * كل الكتابات التجارية. لا شيء هنا يلمس orders أو order_items أو المخزون
 * أو العناوين: الجداول الوحيدة المكتوبة هي customer_profiles و
 * customer_contacts و place_aliases و settings (crm_rules). والتحقق من
 * الصلاحية في الإجراءات (actions.ts) قبل الوصول هنا.
 */

export const CUSTOMER_TYPES = ["technician", "shop", "wholesaler", "consumer", "unknown"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];
export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  technician: "تقني إصلاح",
  shop: "محل",
  wholesaler: "موزّع / تاجر جملة",
  consumer: "فرد",
  unknown: "غير محدّد",
};

export type MutationResult = { ok: true } | { ok: false; error: string };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function validDay(day: string | null | undefined): day is string {
  if (!day || !DAY_RE.test(day)) return false;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

export async function saveCustomerProfile(
  input: { phoneKey: string; customerType: string; vipOverride: boolean | null; notes: string; doNotContact: boolean },
  actor: string
): Promise<MutationResult> {
  if (!isPhoneKey(input.phoneKey)) return { ok: false, error: "زبون غير صالح." };
  if (!(CUSTOMER_TYPES as readonly string[]).includes(input.customerType)) return { ok: false, error: "نوع الزبون غير صالح." };
  const notes = input.notes.trim();
  if (notes.length > 4000) return { ok: false, error: "الملاحظات طويلة جداً (4000 حرف كحد أقصى)." };
  // لا ملف لزبون بلا أي طلبية: الملف يصف زبوناً موجوداً، لا يُنشئ واحداً.
  const exists = await sql`
    select 1 from public.orders
    where '0' || right(regexp_replace(customer_phone, '\\D', '', 'g'), 9) = ${input.phoneKey}
    limit 1
  `;
  if (exists.length === 0) return { ok: false, error: "لا توجد طلبيات لهذا الزبون." };
  await sql`
    insert into public.customer_profiles (phone_key, customer_type, vip_override, notes, do_not_contact, updated_by)
    values (${input.phoneKey}, ${input.customerType}, ${input.vipOverride}, ${notes === "" ? null : notes}, ${input.doNotContact}, ${actor})
    on conflict (phone_key) do update set
      customer_type = excluded.customer_type,
      vip_override = excluded.vip_override,
      notes = excluded.notes,
      do_not_contact = excluded.do_not_contact,
      updated_by = excluded.updated_by
  `;
  return { ok: true };
}

const CHANNELS = ["call", "whatsapp", "other"] as const;
const OUTCOMES = ["ordered", "interested", "no_answer", "not_now", "wrong_number", "not_interested", "other"] as const;

export async function logContact(
  input: { phoneKey: string; channel: string; outcome: string; note: string; nextFollowUpOn: string | null },
  actor: string,
  today = casablancaToday()
): Promise<MutationResult> {
  if (!isPhoneKey(input.phoneKey)) return { ok: false, error: "زبون غير صالح." };
  if (!(CHANNELS as readonly string[]).includes(input.channel)) return { ok: false, error: "اختر وسيلة التواصل." };
  if (!(OUTCOMES as readonly string[]).includes(input.outcome)) return { ok: false, error: "اختر نتيجة التواصل." };
  const note = input.note.trim();
  if (note.length > 1000) return { ok: false, error: "الملاحظة طويلة جداً (1000 حرف كحد أقصى)." };
  let next: string | null = null;
  if (input.nextFollowUpOn) {
    if (!validDay(input.nextFollowUpOn)) return { ok: false, error: "تاريخ المتابعة غير صالح." };
    if (input.nextFollowUpOn <= today) return { ok: false, error: "تاريخ المتابعة يجب أن يكون بعد اليوم." };
    if (input.nextFollowUpOn > addDays(today, 366)) return { ok: false, error: "تاريخ المتابعة بعيد جداً (سنة كحد أقصى)." };
    next = input.nextFollowUpOn;
  }
  await sql`
    insert into public.customer_contacts (phone_key, kind, channel, outcome, note, next_follow_up_on, created_by)
    values (${input.phoneKey}, 'contact', ${input.channel}, ${input.outcome}, ${note === "" ? null : note}, ${next}, ${actor})
  `;
  return { ok: true };
}

export async function snoozeOpportunity(
  phoneKey: string,
  until: string,
  actor: string,
  today = casablancaToday()
): Promise<MutationResult> {
  if (!isPhoneKey(phoneKey)) return { ok: false, error: "زبون غير صالح." };
  if (!validDay(until) || until <= today) return { ok: false, error: "اختر تاريخاً بعد اليوم." };
  if (until > addDays(today, 366)) return { ok: false, error: "التأجيل سنة كحد أقصى." };
  await sql`
    insert into public.customer_contacts (phone_key, kind, next_follow_up_on, created_by)
    values (${phoneKey}, 'snooze', ${until}, ${actor})
  `;
  return { ok: true };
}

export async function setOpportunityState(
  phoneKey: string,
  kind: "close" | "reopen",
  note: string,
  actor: string
): Promise<MutationResult> {
  if (!isPhoneKey(phoneKey)) return { ok: false, error: "زبون غير صالح." };
  const clean = note.trim().slice(0, 1000);
  await sql`
    insert into public.customer_contacts (phone_key, kind, note, created_by)
    values (${phoneKey}, ${kind}, ${clean === "" ? null : clean}, ${actor})
  `;
  return { ok: true };
}

export async function saveCrmRules(input: Record<string, unknown>): Promise<MutationResult> {
  const result = validateCrmRules(input);
  if (!result.ok) return { ok: false, error: `قيمة غير صالحة: ${result.field}` };
  const value = Object.fromEntries(CRM_RULE_KEYS.map((k) => [k, result.rules[k]]));
  await sql`
    insert into public.settings (key, value) values ('crm_rules', ${sql.json(value)})
    on conflict (key) do update set value = excluded.value
  `;
  return { ok: true };
}

/** قرار مراجعة كتابة مدينة. «clear» يعيدها لقراءة القاموس. */
export async function decidePlace(
  raw: string,
  decision: { kind: "confirm"; placeCode: string } | { kind: "unknown" } | { kind: "clear" },
  actor: string
): Promise<MutationResult> {
  const rawKey = rawPlaceKey(raw);
  if (rawKey === "") return { ok: false, error: "كتابة المدينة فارغة." };
  if (decision.kind === "clear") {
    await sql`delete from public.place_aliases where raw_key = ${rawKey}`;
    return { ok: true };
  }
  if (decision.kind === "confirm" && !placeByCode(decision.placeCode)) return { ok: false, error: "المكان غير معروف." };
  const status = decision.kind === "confirm" ? "confirmed" : "unknown";
  const code = decision.kind === "confirm" ? decision.placeCode : null;
  await sql`
    insert into public.place_aliases (raw_key, status, place_code, decided_by)
    values (${rawKey}, ${status}, ${code}, ${actor})
    on conflict (raw_key) do update set
      status = excluded.status, place_code = excluded.place_code,
      decided_by = excluded.decided_by, decided_at = now()
  `;
  return { ok: true };
}
