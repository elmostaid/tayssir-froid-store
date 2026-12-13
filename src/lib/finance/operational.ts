import { isOpenStatus, type OrderFact } from "@/lib/crm/facts";

/**
 * الصورة التشغيلية للشهر — نقية.
 *
 * تكمّل «الربح المؤكد بالفواتير» (financeSummary) ولا تعوّضه: هنا كل طلبية
 * «مسلّمة» تُحسب (بتاريخ الطلبية)، حتى قبل وصول فاتورة الناقل، فالرقم أقرب
 * للواقع اليومي وأقل يقيناً. والعرضان يحملان اسمين مختلفين في الصفحة.
 *
 * ## بلا تكرار التوصيل
 *
 * تكلفة التوصيل تُؤخذ من الطلبية نفسها مرة واحدة (رسوم الناقل من التسوية،
 * وإلا المدخلة يدوياً). لا يوجد تصنيف «توصيل» في المصاريف، والصفحة تنبّه
 * ألّا تُسجَّل فواتير شركات التوصيل مصروفاً. طلبية بلا تكلفة معروفة تُعدّ
 * وتُعرض — لا يُخترع لها رقم.
 *
 * ## متى يُسمّى الربح «صافياً نهائياً»
 *
 * الإقفال وحده لا يكفي. الشهر «نهائي» فقط إذا اجتمعت كلها (`finalityGaps`):
 *   1. أُقفلت مصاريفه («المصاريف مكتملة»)؛
 *   2. وكل تصنيف أساسي بلا مصروف أكّد صاحب الحساب صراحةً أنه فارغ؛
 *   3. وكل طلبية مسلّمة أو راجعة لها تكلفة توصيل معروفة؛
 *   4. وكل طلبية مسلّمة لها ثمن شراء محفوظ (لا تقديري)؛
 *   5. ولا طلبية مفتوحة (جديدة/مؤكدة/مرسلة…) بتاريخ ذلك الشهر.
 * وإلا فهو «بعد المصاريف المسجلة» — أو «مقفل لكن ليس نهائياً» مع سبب كل
 * نقص — لأن أي نقص منها يجعل الرقم أكبر أو أصغر من الحقيقة.
 *
 * ## الهدف
 *
 * «الربح الصافي» هنا = ربح الشركة بعد كل المصاريف، **قبل** توزيعه بين
 * الشريكين. فسحب الشريك ليس مصروفاً ولا يُسجَّل في المصاريف.
 */

export type MonthOperational = {
  month: string; // YYYY-MM
  deliveredOrders: number;
  salesCents: number;
  grossProfitCents: number;
  approximateOrders: number;
  deliveryKnownOrders: number;
  deliveryUnknownOrders: number;
  /** ما دفعه الزبائن − التكلفة المعروفة، على الطلبيات المسلّمة ذات التكلفة المعروفة. */
  deliveryNetCents: number;
  returnedOrders: number;
  returnLossCents: number;
  shippedOrders: number;
  shippedSalesCents: number;
  expensesCents: number;
  expensesByCategory: Record<string, number>;
  /** الربح الخام + صافي التوصيل − خسائر الرجعات − المصاريف المسجلة. */
  afterExpensesCents: number;
  closed: boolean;
  /** تصنيفات أساسية بلا أي مصروف في هذا الشهر (تحذير: ربما لم تُسجَّل). */
  missingCoreCategories: string[];
  /** منها: ما أكّد صاحب الحساب عند الإقفال أنه فارغ فعلاً هذا الشهر. */
  confirmedEmptyCategories: string[];
  /** راجعة بلا تكلفة توصيل معروفة: خسارتها غير محسوبة. */
  returnUnknownOrders: number;
  /** طلبيات بتاريخ الشهر لم تُحسم بعد (جديدة، مؤكدة، قيد التحضير، مرسلة…). */
  openOrders: number;
  /**
   * تقدير تكلفة التوصيل الناقصة (مسلّمة + راجعة بلا تكلفة) بمتوسط التكلفة
   * المعروفة للشهر. للعرض فقط — **لا يدخل** في أي مجموع. null إن لم تُعرف
   * أي تكلفة في الشهر.
   */
  estimatedMissingDeliveryCostCents: number | null;
  /** أسباب عدم النهائية، بالعربية. فارغة ⇔ الشهر نهائي. */
  finalityGaps: string[];
  /** مقفل وبلا أي نقص: الرقم صافٍ نهائي. */
  final: boolean;
};

export const CORE_EXPENSE_CATEGORIES = ["advertising", "rent", "wages", "packaging"] as const;

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

export function buildMonth(input: {
  month: string;
  orders: OrderFact[];
  expensesByCategory: Record<string, number>;
  closed: boolean;
  /** التصنيفات التي أُكِّد فراغها عند الإقفال (انظر setMonthClosed). */
  confirmedEmptyCategories?: string[];
}): MonthOperational {
  const missingCore: string[] = CORE_EXPENSE_CATEGORIES.filter((c) => !input.expensesByCategory[c]);
  const confirmedEmpty = input.closed ? (input.confirmedEmptyCategories ?? []).filter((c) => missingCore.includes(c)) : [];
  const m: MonthOperational = {
    month: input.month,
    deliveredOrders: 0,
    salesCents: 0,
    grossProfitCents: 0,
    approximateOrders: 0,
    deliveryKnownOrders: 0,
    deliveryUnknownOrders: 0,
    deliveryNetCents: 0,
    returnedOrders: 0,
    returnLossCents: 0,
    shippedOrders: 0,
    shippedSalesCents: 0,
    expensesCents: Object.values(input.expensesByCategory).reduce((a, b) => a + b, 0),
    expensesByCategory: input.expensesByCategory,
    afterExpensesCents: 0,
    closed: input.closed,
    missingCoreCategories: missingCore,
    confirmedEmptyCategories: confirmedEmpty,
    returnUnknownOrders: 0,
    openOrders: 0,
    estimatedMissingDeliveryCostCents: null,
    finalityGaps: [],
    final: false,
  };
  let knownCostSum = 0;
  let knownCostCount = 0;
  for (const o of input.orders) {
    if (monthOf(o.day) !== input.month) continue;
    if (o.status === "delivered") {
      m.deliveredOrders += 1;
      m.salesCents += o.itemsCents;
      m.grossProfitCents += o.itemsCents - o.cogsCents;
      if (!o.fullSnapshot) m.approximateOrders += 1;
      if (o.deliveryCostCents === null) m.deliveryUnknownOrders += 1;
      else {
        m.deliveryKnownOrders += 1;
        m.deliveryNetCents += o.deliveryFeeCents - o.deliveryCostCents;
        knownCostSum += o.deliveryCostCents;
        knownCostCount += 1;
      }
    } else if (o.status === "returned") {
      m.returnedOrders += 1;
      if (o.deliveryCostCents !== null) {
        m.returnLossCents += o.deliveryCostCents;
        knownCostSum += o.deliveryCostCents;
        knownCostCount += 1;
      } else m.returnUnknownOrders += 1;
    }
    if (o.status === "shipped") {
      m.shippedOrders += 1;
      m.shippedSalesCents += o.itemsCents;
    }
    // المؤرشفة خرجت من العمل اليومي بقرار إنسان: لا تُبقي الشهر مفتوحاً.
    if (isOpenStatus(o.status) && !o.archived) m.openOrders += 1;
  }
  const missingCost = m.deliveryUnknownOrders + m.returnUnknownOrders;
  if (missingCost > 0 && knownCostCount > 0) {
    m.estimatedMissingDeliveryCostCents = Math.round(knownCostSum / knownCostCount) * missingCost;
  }
  m.finalityGaps = finalityGaps(m);
  m.final = m.finalityGaps.length === 0;
  m.afterExpensesCents = m.grossProfitCents + m.deliveryNetCents - m.returnLossCents - m.expensesCents;
  return m;
}

/** لماذا ليس هذا الشهر نهائياً؟ قائمة فارغة ⇔ نهائي. نقية، للعرض والاختبار. */
export function finalityGaps(m: Pick<
  MonthOperational,
  | "closed" | "missingCoreCategories" | "confirmedEmptyCategories" | "deliveryUnknownOrders"
  | "returnUnknownOrders" | "approximateOrders" | "openOrders" | "shippedOrders"
>): string[] {
  const gaps: string[] = [];
  if (!m.closed) gaps.push("المصاريف لم تُقفل بعد");
  const unconfirmed = m.missingCoreCategories.filter((c) => !m.confirmedEmptyCategories.includes(c));
  if (m.closed && unconfirmed.length) gaps.push(`تصنيفات أساسية بلا مصروف ولا تأكيد: ${unconfirmed.length}`);
  if (m.deliveryUnknownOrders) gaps.push(`${m.deliveryUnknownOrders} طلبية مسلّمة بلا تكلفة توصيل مسجّلة`);
  if (m.returnUnknownOrders) gaps.push(`${m.returnUnknownOrders} رجعة بلا تكلفة توصيل مسجّلة`);
  if (m.approximateOrders) gaps.push(`${m.approximateOrders} طلبية بثمن شراء تقديري`);
  if (m.openOrders) {
    gaps.push(`${m.openOrders} طلبية لم تُحسم بعد${m.shippedOrders ? ` (منها ${m.shippedOrders} مرسلة)` : ""}`);
  }
  return gaps;
}

export type GoalProgress = {
  year: number;
  goalCents: number;
  started: boolean;
  /** الشهور المنتهية من السنة (حتى الشهر الماضي) والحالي. */
  months: MonthOperational[];
  achievedCents: number;
  /** كل الشهور المحسوبة مقفلة؟ (الإقفال وحده لا يجعل الرقم صافياً.) */
  allClosed: boolean;
  /** كل الشهور المحسوبة نهائية؟ وحدها تجعل «المحقق» ربحاً صافياً. */
  allFinal: boolean;
  finalMonths: number;
  remainingCents: number;
  remainingMonths: number;
  requiredPerMonthCents: number;
  /** متوسط آخر 3 شهور كاملة قبل اليوم (حتى لو قبل بداية سنة الهدف). */
  recentPacePerMonthCents: number | null;
  recentPaceMonths: string[];
};

export function goalProgress(input: {
  goal: { year: number; amountMad: number };
  today: string;
  monthsByKey: Map<string, MonthOperational>;
}): GoalProgress {
  const { goal, today } = input;
  const goalCents = Math.round(goal.amountMad * 100);
  const currentMonth = today.slice(0, 7);
  const year = goal.year;
  const started = today >= `${year}-01-01`;
  const months: MonthOperational[] = [];
  for (let i = 1; i <= 12; i += 1) {
    const key = `${year}-${String(i).padStart(2, "0")}`;
    if (key > currentMonth) break;
    const m = input.monthsByKey.get(key);
    if (m) months.push(m);
  }
  const achieved = months.reduce((s, m) => s + m.afterExpensesCents, 0);
  const elapsedFull = started ? months.filter((m) => m.month < currentMonth).length : 0;
  const remainingMonths = started ? Math.max(12 - elapsedFull, 1) : 12;
  const remaining = Math.max(goalCents - achieved, 0);

  // الوتيرة: آخر 3 شهور كاملة قبل الشهر الحالي، مهما كانت السنة.
  const past = [...input.monthsByKey.values()]
    .filter((m) => m.month < currentMonth)
    .sort((a, b) => (a.month < b.month ? 1 : -1))
    .slice(0, 3);
  return {
    year,
    goalCents,
    started,
    months,
    achievedCents: achieved,
    allClosed: months.length > 0 && months.every((m) => m.closed),
    allFinal: months.length > 0 && months.every((m) => m.final),
    finalMonths: months.filter((m) => m.final).length,
    remainingCents: remaining,
    remainingMonths,
    requiredPerMonthCents: Math.ceil(remaining / remainingMonths),
    recentPacePerMonthCents: past.length ? Math.round(past.reduce((s, m) => s + m.afterExpensesCents, 0) / past.length) : null,
    recentPaceMonths: past.map((m) => m.month),
  };
}
