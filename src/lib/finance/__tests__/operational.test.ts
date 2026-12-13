import { describe, expect, test } from "vitest";
import { buildMonth, goalProgress, type MonthOperational } from "@/lib/finance/operational";
import type { OrderFact } from "@/lib/crm/facts";

let seq = 0;
const o = (p: Partial<OrderFact>): OrderFact => {
  seq += 1;
  return {
    id: seq, orderNumber: `T${seq}`, status: "delivered", source: "website", createdAt: "", day: "2026-11-10",
    itemsCents: 100_000, cogsCents: 70_000, fullSnapshot: true, deliveryFeeCents: 3_500, deliveryCostCents: 4_000,
    deliveryCostSource: "carrier", archived: false, customerName: "", cityRaw: "", phoneKey: null, phoneRaw: "",
    cancellationReason: null, ...p,
  };
};

describe("الصورة التشغيلية للشهر", () => {
  test("خام ← توصيل (مرة واحدة) ← رجعات ← مصاريف", () => {
    const orders = [
      o({}),
      o({ deliveryCostCents: null }),
      o({ status: "returned", deliveryCostCents: 7_000 }),
      o({ status: "shipped", itemsCents: 50_000 }),
      o({ status: "cancelled" }),
      o({ day: "2026-10-01" }),
    ];
    const m = buildMonth({ month: "2026-11", orders, expensesByCategory: { advertising: 280_000, rent: 100_000 }, closed: false });
    expect(m.deliveredOrders).toBe(2);
    expect(m.salesCents).toBe(200_000);
    expect(m.grossProfitCents).toBe(60_000);
    expect(m.deliveryKnownOrders).toBe(1);
    expect(m.deliveryUnknownOrders).toBe(1);
    expect(m.deliveryNetCents).toBe(-500);
    expect(m.returnLossCents).toBe(7_000);
    expect(m.shippedSalesCents).toBe(50_000);
    expect(m.expensesCents).toBe(380_000);
    expect(m.afterExpensesCents).toBe(60_000 - 500 - 7_000 - 380_000);
    expect(m.missingCoreCategories).toEqual(["wages", "packaging"]);
    expect(m.closed).toBe(false);
  });
});

describe("متتبع الهدف", () => {
  const month = (key: string, after: number, closed = false): MonthOperational => ({
    ...buildMonth({ month: key, orders: [], expensesByCategory: {}, closed }),
    afterExpensesCents: after,
  });

  test("قبل بداية السنة: لم يبدأ، والمطلوب = الهدف ÷ 12، والوتيرة من آخر 3 شهور كاملة", () => {
    const monthsByKey = new Map([
      ["2026-09", month("2026-09", 2_000_000)],
      ["2026-10", month("2026-10", 4_000_000)],
      ["2026-11", month("2026-11", 3_000_000)],
      ["2026-12", month("2026-12", 100_000)],
    ]);
    const p = goalProgress({ goal: { year: 2027, amountMad: 2_000_000 }, today: "2026-12-13", monthsByKey });
    expect(p.started).toBe(false);
    expect(p.requiredPerMonthCents).toBe(Math.ceil(200_000_000 / 12));
    expect(p.recentPacePerMonthCents).toBe(3_000_000);
    expect(p.recentPaceMonths).toEqual(["2026-11", "2026-10", "2026-09"]);
  });

  test("خلال السنة: المحقق والمتبقي والمطلوب لما تبقى، و«صافٍ» فقط إن أُقفلت كل الشهور", () => {
    const monthsByKey = new Map([
      ["2027-01", month("2027-01", 10_000_000, true)],
      ["2027-02", month("2027-02", 20_000_000, false)],
      ["2027-03", month("2027-03", 1_000_000, false)],
    ]);
    const p = goalProgress({ goal: { year: 2027, amountMad: 2_000_000 }, today: "2027-03-05", monthsByKey });
    expect(p.started).toBe(true);
    expect(p.achievedCents).toBe(31_000_000);
    expect(p.remainingCents).toBe(200_000_000 - 31_000_000);
    expect(p.remainingMonths).toBe(10);
    expect(p.requiredPerMonthCents).toBe(Math.ceil((200_000_000 - 31_000_000) / 10));
    expect(p.allClosed).toBe(false);
  });
});

describe("نهائي أم مقفل فقط — لا ربح صافٍ مضلِّل", () => {
  const allCore = { advertising: 100_000, rent: 100_000, wages: 100_000, packaging: 10_000 };
  const clean = () => [o({}), o({ status: "returned", deliveryCostCents: 4_000 })];

  test("مقفل + كل التكاليف معروفة + لا طلبية مفتوحة + كل التصنيفات ⇒ نهائي", () => {
    const m = buildMonth({ month: "2026-11", orders: clean(), expensesByCategory: allCore, closed: true });
    expect(m.finalityGaps).toEqual([]);
    expect(m.final).toBe(true);
  });

  test("غير مقفل ⇒ ليس نهائياً ولو كانت البيانات كاملة", () => {
    const m = buildMonth({ month: "2026-11", orders: clean(), expensesByCategory: allCore, closed: false });
    expect(m.final).toBe(false);
    expect(m.finalityGaps).toContain("المصاريف لم تُقفل بعد");
  });

  test("مقفل لكن طلبية مسلّمة بلا تكلفة توصيل ⇒ ليس نهائياً، والتقدير خارج المجموع", () => {
    const orders = [...clean(), o({ deliveryCostCents: null })];
    const m = buildMonth({ month: "2026-11", orders, expensesByCategory: allCore, closed: true });
    expect(m.final).toBe(false);
    expect(m.finalityGaps.join(" ")).toContain("بلا تكلفة توصيل");
    // متوسط المعروف (4,000 و4,000) × 1 ناقصة
    expect(m.estimatedMissingDeliveryCostCents).toBe(4_000);
    // التقدير لا يُخصم: الرقم كما هو بدونه
    expect(m.afterExpensesCents).toBe(m.grossProfitCents + m.deliveryNetCents - m.returnLossCents - m.expensesCents);
  });

  test("مقفل لكن رجعة بلا تكلفة ⇒ ليس نهائياً", () => {
    const orders = [...clean(), o({ status: "returned", deliveryCostCents: null })];
    const m = buildMonth({ month: "2026-11", orders, expensesByCategory: allCore, closed: true });
    expect(m.returnUnknownOrders).toBe(1);
    expect(m.final).toBe(false);
  });

  test("مقفل لكن طلبية مرسلة/مؤكدة لم تُحسم ⇒ ليس نهائياً؛ والمؤرشفة لا تُبقيه مفتوحاً", () => {
    const open = buildMonth({
      month: "2026-11",
      orders: [...clean(), o({ status: "shipped" }), o({ status: "confirmed" })],
      expensesByCategory: allCore,
      closed: true,
    });
    expect(open.openOrders).toBe(2);
    expect(open.final).toBe(false);
    const archived = buildMonth({
      month: "2026-11",
      orders: [...clean(), o({ status: "new", archived: true })],
      expensesByCategory: allCore,
      closed: true,
    });
    expect(archived.final).toBe(true);
  });

  test("مقفل لكن ثمن شراء تقديري ⇒ ليس نهائياً", () => {
    const m = buildMonth({ month: "2026-11", orders: [...clean(), o({ fullSnapshot: false })], expensesByCategory: allCore, closed: true });
    expect(m.final).toBe(false);
  });

  test("تصنيف أساسي فارغ: نهائي فقط إن أُكِّد فراغه عند الإقفال", () => {
    const noRent = { advertising: 100_000, wages: 100_000, packaging: 10_000 };
    const unconfirmed = buildMonth({ month: "2026-11", orders: clean(), expensesByCategory: noRent, closed: true });
    expect(unconfirmed.final).toBe(false);
    const confirmed = buildMonth({
      month: "2026-11", orders: clean(), expensesByCategory: noRent, closed: true, confirmedEmptyCategories: ["rent"],
    });
    expect(confirmed.final).toBe(true);
    // التأكيد بلا إقفال لا قيمة له
    const notClosed = buildMonth({
      month: "2026-11", orders: clean(), expensesByCategory: noRent, closed: false, confirmedEmptyCategories: ["rent"],
    });
    expect(notClosed.confirmedEmptyCategories).toEqual([]);
  });

  test("الهدف «صافٍ» فقط إن كانت كل الشهور نهائية — الإقفال وحده لا يكفي", () => {
    const closedButGap = buildMonth({
      month: "2027-01", orders: [o({ day: "2027-01-05", deliveryCostCents: null })], expensesByCategory: allCore, closed: true,
    });
    const finalMonth = buildMonth({ month: "2027-02", orders: [o({ day: "2027-02-05" })], expensesByCategory: allCore, closed: true });
    const p = goalProgress({
      goal: { year: 2027, amountMad: 2_000_000 },
      today: "2027-03-01",
      monthsByKey: new Map([["2027-01", closedButGap], ["2027-02", finalMonth]]),
    });
    expect(p.allClosed).toBe(true);
    expect(p.allFinal).toBe(false);
    expect(p.finalMonths).toBe(1);
  });
});
