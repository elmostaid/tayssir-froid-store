import { z } from "zod";

/**
 * معايير تصنيف الزبائن والفرص — مبنية على أرقام الدراسة (12/12/2026)،
 * وقابلة للتعديل من صفحة الإعدادات (المفتاح crm_rules). القيمة المحفوظة
 * تُدمج فوق القيم الافتراضية: حقل ناقص أو غير صالح يأخذ الافتراضي، فلا
 * يكسر خطأ إدخال واحد التصنيف كله.
 */
export const DEFAULT_CRM_RULES = {
  /** طلبيتان مسلّمتان بينهما أقل من هذا = زيارة واحدة (نفس الطلب مقسوماً). */
  visitGapDays: 3,
  /** «جديد»: زيارة واحدة، وأول تسليم منذ هذا العدد من الأيام أو أقل. */
  newMaxDays: 45,
  /** «غير نشط»: لا تسليم منذ أكثر من هذا. */
  inactiveDays: 90,
  /** «دائم»: هذا العدد من الزيارات فأكثر… */
  loyalMinVisits: 4,
  /** …أو هذا العدد بفاصل معتاد لا يتجاوز loyalAltMaxGapDays ونشاط خلال loyalActiveDays. */
  loyalAltVisits: 3,
  loyalAltMaxGapDays: 35,
  loyalActiveDays: 60,
  /** VIP: ضمن أعلى هذه النسبة من المشترين في الربح الخام… */
  vipTopShare: 0.1,
  /** …وربحه الخام لا يقل عن هذا (درهم). */
  vipMinGrossProfitMad: 1500,
  /** متأخر: صمت أطول من (المعامل × الفاصل المعتاد) ومن الحد الأدنى. */
  overdueFactor: 2,
  overdueMinDays: 30,
  /** «اقترب موعده»: الموعد المتوقع خلال هذا العدد من الأيام (أو فات قليلاً). */
  dueSoonDays: 5,
  /** «زبون مهم توقف»: مهم وصامت منذ أكثر من هذا. */
  importantInactiveDays: 45,
  /** مهم = VIP، أو ربح خام لا يقل عن هذا (درهم). */
  importantMinGrossProfitMad: 1000,
  /** لا تُقترح فرصة لزبون تواصلنا معه خلال هذه الأيام (إلا إن حلّ موعد متابعته). */
  contactCooldownDays: 7,
} as const;

export type CrmRules = { -readonly [K in keyof typeof DEFAULT_CRM_RULES]: number };

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const SCHEMA = {
  visitGapDays: int(0, 30),
  newMaxDays: int(1, 365),
  inactiveDays: int(7, 730),
  loyalMinVisits: int(2, 50),
  loyalAltVisits: int(2, 50),
  loyalAltMaxGapDays: int(1, 365),
  loyalActiveDays: int(1, 730),
  vipTopShare: z.coerce.number().min(0.01).max(0.5),
  vipMinGrossProfitMad: int(0, 10_000_000),
  overdueFactor: z.coerce.number().min(1).max(10),
  overdueMinDays: int(1, 365),
  dueSoonDays: int(0, 60),
  importantInactiveDays: int(7, 730),
  importantMinGrossProfitMad: int(0, 10_000_000),
  contactCooldownDays: int(0, 90),
} satisfies Record<keyof CrmRules, z.ZodType<number>>;

export const CRM_RULE_KEYS = Object.keys(DEFAULT_CRM_RULES) as (keyof CrmRules)[];

/** يدمج القيمة المحفوظة فوق الافتراضي، حقلاً حقلاً. */
export function parseCrmRules(stored: unknown): CrmRules {
  const out: CrmRules = { ...DEFAULT_CRM_RULES };
  if (!stored || typeof stored !== "object") return out;
  for (const key of CRM_RULE_KEYS) {
    const raw = (stored as Record<string, unknown>)[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const parsed = SCHEMA[key].safeParse(raw);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

/** للحفظ من نموذج الإعدادات: يرفض القيم الخاطئة بدل تجاهلها بصمت. */
export function validateCrmRules(input: Record<string, unknown>):
  | { ok: true; rules: CrmRules }
  | { ok: false; field: keyof CrmRules } {
  const out: CrmRules = { ...DEFAULT_CRM_RULES };
  for (const key of CRM_RULE_KEYS) {
    const parsed = SCHEMA[key].safeParse(input[key]);
    if (!parsed.success) return { ok: false, field: key };
    out[key] = parsed.data;
  }
  return { ok: true, rules: out };
}

export const CRM_RULE_LABELS: Record<keyof CrmRules, string> = {
  visitGapDays: "طلبيتان بينهما أقل من (يوم) = زيارة واحدة",
  newMaxDays: "«جديد»: أول تسليم منذ (يوم) أو أقل",
  inactiveDays: "«غير نشط»: بلا تسليم منذ أكثر من (يوم)",
  loyalMinVisits: "«دائم»: عدد الزيارات الأدنى",
  loyalAltVisits: "«دائم» بديل: عدد زيارات",
  loyalAltMaxGapDays: "…بفاصل معتاد لا يتجاوز (يوم)",
  loyalActiveDays: "…ونشِط خلال آخر (يوم)",
  vipTopShare: "VIP: أعلى نسبة من المشترين في الربح (0.10 = 10%)",
  vipMinGrossProfitMad: "VIP: ربح خام أدنى (درهم)",
  overdueFactor: "«متأخر»: الصمت أطول من الفاصل المعتاد × ",
  overdueMinDays: "«متأخر»: ولا يقل الصمت عن (يوم)",
  dueSoonDays: "«اقترب موعده»: خلال (يوم)",
  importantInactiveDays: "«مهم توقف»: صامت منذ أكثر من (يوم)",
  importantMinGrossProfitMad: "«مهم»: ربح خام أدنى (درهم)",
  contactCooldownDays: "لا نقترح من تواصلنا معه خلال (يوم)",
};
