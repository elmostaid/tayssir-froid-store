import { daysBetween } from "@/lib/crm/facts";
import type { Customer } from "@/lib/crm/customers";
import type { CrmRules } from "@/lib/crm/rules";

/**
 * الفرص التجارية اليومية — دالة نقية.
 *
 * تقترح فقط: **لا رسالة تُرسل لأحد.** التواصل بشري، والنظام يسجّل ما فعله
 * الإنسان (customer_contacts) ويحترمه: لا يعيد اقتراح زبون تواصلنا معه
 * للتو، ولا زبون أجّلناه أو أغلقنا فرصته، ولا من لديه طلبية جارية.
 */

export type ContactRow = {
  id: number;
  phoneKey: string;
  kind: "contact" | "snooze" | "close" | "reopen";
  channel: "call" | "whatsapp" | "other" | null;
  outcome: ContactOutcome | null;
  note: string | null;
  nextFollowUpOn: string | null;
  relatedOrderId: number | null;
  createdBy: string;
  createdAt: string;
  /** يوم التسجيل بتوقيت الدار البيضاء. */
  day: string;
};

export type ContactOutcome =
  | "ordered" | "interested" | "no_answer" | "not_now" | "wrong_number" | "not_interested" | "other";

export const OUTCOME_LABELS: Record<ContactOutcome, string> = {
  ordered: "طلب",
  interested: "مهتم",
  no_answer: "لم يردّ",
  not_now: "ليس الآن",
  wrong_number: "رقم خاطئ",
  not_interested: "غير مهتم",
  other: "أخرى",
};

export const CHANNEL_LABELS = { call: "مكالمة", whatsapp: "واتساب", other: "أخرى" } as const;

export type ContactState = {
  lastContact: ContactRow | null;
  /** موعد المتابعة المقبل (من آخر تواصل أو تأجيل لم يُلغَ). */
  nextFollowUpOn: string | null;
  snoozedUntil: string | null;
  closedOn: string | null;
  history: ContactRow[];
};

/** يستخلص حالة الفرصة من السجل (الأحدث أولاً أو أي ترتيب). */
export function contactState(rows: ContactRow[], today: string): ContactState {
  const history = [...rows].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id));
  const lastContact = history.find((r) => r.kind === "contact") ?? null;
  let snoozedUntil: string | null = null;
  let closedOn: string | null = null;
  let nextFollowUpOn: string | null = null;
  // نقرأ من الأحدث: «reopen» يلغي كل ما قبله من تأجيل وإغلاق.
  for (const r of history) {
    if (r.kind === "reopen") break;
    if (r.kind === "close" && closedOn === null) closedOn = r.day;
    if (r.kind === "snooze" && snoozedUntil === null && r.nextFollowUpOn) snoozedUntil = r.nextFollowUpOn;
    if (nextFollowUpOn === null && r.nextFollowUpOn && (r.kind === "contact" || r.kind === "snooze")) {
      nextFollowUpOn = r.nextFollowUpOn;
    }
  }
  if (snoozedUntil !== null && snoozedUntil <= today) snoozedUntil = null;
  return { lastContact, nextFollowUpOn, snoozedUntil, closedOn, history };
}

export type OpportunityKind = "follow_up" | "overdue" | "important_stopped" | "due_soon";

export const OPPORTUNITY_LABELS: Record<OpportunityKind, string> = {
  follow_up: "متابعة حان موعدها",
  overdue: "تأخّر عن موعده المعتاد",
  important_stopped: "زبون مهم توقف",
  due_soon: "اقترب موعد شرائه",
};

export type Opportunity = {
  customer: Customer;
  kind: OpportunityKind;
  score: number;
  reason: string;
  state: ContactState;
};

export type ExclusionReason =
  | "open_order" | "do_not_contact" | "snoozed" | "closed" | "recently_contacted" | "wrong_number";

export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  open_order: "لديه طلبية جارية",
  do_not_contact: "«لا تتصل»",
  snoozed: "مؤجَّلة",
  closed: "مغلقة",
  recently_contacted: "تواصلنا معه مؤخراً",
  wrong_number: "رقم خاطئ مسجَّل",
};

export type OpportunitiesResult = {
  items: Opportunity[];
  excluded: Record<ExclusionReason, number>;
  /** زبائن كانوا سيظهرون لولا الاستبعاد — للشفافية. */
  excludedSamples: { customer: Customer; reason: ExclusionReason }[];
};

export function isImportant(c: Customer, rules: CrmRules): boolean {
  return c.vip || c.grossProfitCents >= rules.importantMinGrossProfitMad * 100;
}

function detectKind(c: Customer, state: ContactState, rules: CrmRules, today: string): { kind: OpportunityKind; urgency: number; reason: string } | null {
  const silence = c.daysSinceLastDelivered;
  if (state.nextFollowUpOn && state.nextFollowUpOn <= today) {
    return { kind: "follow_up", urgency: 1.5, reason: `موعد المتابعة ${state.nextFollowUpOn}` };
  }
  if (c.delivered === 0 || silence === null) return null;
  if (c.visits >= 2 && c.avgGapDays !== null) {
    const threshold = Math.max(rules.overdueFactor * c.avgGapDays, rules.overdueMinDays);
    if (silence > threshold) {
      return {
        kind: "overdue",
        urgency: Math.min(silence / threshold, 3),
        reason: `يشتري عادة كل ${c.avgGapDays} يوماً، وصامت منذ ${silence} يوماً`,
      };
    }
  }
  if (isImportant(c, rules) && silence > rules.importantInactiveDays) {
    return {
      kind: "important_stopped",
      urgency: 1.2 * Math.min(silence / rules.importantInactiveDays, 2),
      reason: `${c.vip ? "VIP" : "زبون مهم"}، آخر تسليم منذ ${silence} يوماً`,
    };
  }
  if (c.visits >= 2 && c.expectedNextDay) {
    const until = daysBetween(today, c.expectedNextDay);
    if (until <= rules.dueSoonDays) {
      return {
        kind: "due_soon",
        urgency: 0.8,
        reason: until >= 0 ? `موعده المتوقع بعد ${until} يوم (${c.expectedNextDay})` : `فات موعده المتوقع بـ${-until} يوم`,
      };
    }
  }
  return null;
}

export function buildOpportunities(input: {
  customers: Customer[];
  contacts: ContactRow[];
  rules: CrmRules;
  today: string;
}): OpportunitiesResult {
  const { rules, today } = input;
  const byKey = new Map<string, ContactRow[]>();
  for (const r of input.contacts) {
    const list = byKey.get(r.phoneKey);
    if (list) list.push(r);
    else byKey.set(r.phoneKey, [r]);
  }
  const excluded: Record<ExclusionReason, number> = {
    open_order: 0, do_not_contact: 0, snoozed: 0, closed: 0, recently_contacted: 0, wrong_number: 0,
  };
  const excludedSamples: OpportunitiesResult["excludedSamples"] = [];
  const items: Opportunity[] = [];

  for (const c of input.customers) {
    const state = contactState(byKey.get(c.key) ?? [], today);
    const found = detectKind(c, state, rules, today);
    if (!found) continue;

    // إغلاق يسقط تلقائياً بطلبية مسلّمة جديدة بعده.
    const closed = state.closedOn !== null && (c.lastDeliveredDay === null || c.lastDeliveredDay <= state.closedOn);
    const last = state.lastContact;
    const lastAfterDelivery = last && (c.lastDeliveredDay === null || last.day >= c.lastDeliveredDay);
    let reason: ExclusionReason | null = null;
    if (c.profile?.doNotContact) reason = "do_not_contact";
    else if (c.open > 0) reason = "open_order";
    else if (closed) reason = "closed";
    else if (state.snoozedUntil) reason = "snoozed";
    else if (lastAfterDelivery && (last.outcome === "wrong_number" || last.outcome === "not_interested")) {
      reason = last.outcome === "wrong_number" ? "wrong_number" : "closed";
    } else if (
      found.kind !== "follow_up" &&
      last &&
      daysBetween(last.day, today) < rules.contactCooldownDays
    ) {
      reason = "recently_contacted";
    }
    if (reason) {
      excluded[reason] += 1;
      if (excludedSamples.length < 50) excludedSamples.push({ customer: c, reason });
      continue;
    }

    const avgProfitMad = c.delivered ? c.grossProfitCents / 100 / c.delivered : 0;
    const loyalty = 1 + 0.25 * Math.min(Math.max(c.visits - 1, 0), 4);
    const vipFactor = c.vip ? 1.3 : 1;
    const score = Math.round(Math.max(avgProfitMad, 0) * loyalty * found.urgency * vipFactor);
    items.push({ customer: c, kind: found.kind, score, reason: found.reason, state });
  }

  items.sort((a, b) => b.score - a.score || b.customer.grossProfitCents - a.customer.grossProfitCents);
  return { items, excluded, excludedSamples };
}
