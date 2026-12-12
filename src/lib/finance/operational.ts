import type { OrderFact } from "@/lib/crm/facts";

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
 * ## متى يُسمّى الربح «صافياً»
 *
 * فقط حين يُقفل الشهر («المصاريف مكتملة»). قبل ذلك هو «الربح بعد المصاريف
 * المسجلة» مع تحذير، لأن مصروفاً لم يُسجَّل بعد يجعله أكبر من الحقيقة.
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
}): MonthOperational {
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
    missingCoreCategories: CORE_EXPENSE_CATEGORIES.filter((c) => !input.expensesByCategory[c]),
  };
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
      }
    } else if (o.status === "returned") {
      m.returnedOrders += 1;
      if (o.deliveryCostCents !== null) m.returnLossCents += o.deliveryCostCents;
    } else if (o.status === "shipped") {
      m.shippedOrders += 1;
      m.shippedSalesCents += o.itemsCents;
    }
  }
  m.afterExpensesCents = m.grossProfitCents + m.deliveryNetCents - m.returnLossCents - m.expensesCents;
  return m;
}

export type GoalProgress = {
  year: number;
  goalCents: number;
  started: boolean;
  /** الشهور المنتهية من السنة (حتى الشهر الماضي) والحالي. */
  months: MonthOperational[];
  achievedCents: number;
  /** كل الشهور المحسوبة مقفلة؟ إلا = الرقم «بعد المصاريف المسجلة» لا «صافٍ». */
  allClosed: boolean;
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
    remainingCents: remaining,
    remainingMonths,
    requiredPerMonthCents: Math.ceil(remaining / remainingMonths),
    recentPacePerMonthCents: past.length ? Math.round(past.reduce((s, m) => s + m.afterExpensesCents, 0) / past.length) : null,
    recentPaceMonths: past.map((m) => m.month),
  };
}
