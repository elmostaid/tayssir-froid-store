import { describe, expect, test } from "vitest";
import { activeWebMinimum, belowMinimumMessage, parseWebMinOrderTrial } from "@/lib/orders/minOrderTrial";
import { trialImpact, windowStats } from "@/lib/orders/minOrderTrialImpact";
import type { OrderFact } from "@/lib/crm/facts";

describe("قراءة إعداد التجربة", () => {
  test("غياب الإعداد أو قيمة تالفة = مطفأة بحد 200", () => {
    expect(parseWebMinOrderTrial(undefined)).toEqual({ enabled: false, amountMad: 200, startedOn: null, endsOn: null });
    expect(parseWebMinOrderTrial({ enabled: "yes", amountMad: -5, startedOn: "غدا" })).toEqual({ enabled: false, amountMad: 200, startedOn: null, endsOn: null });
  });
  test("السريان: مفعّلة وداخل مدتها فقط", () => {
    const t = { enabled: true, amountMad: 200, startedOn: "2026-12-15", endsOn: "2027-01-11" };
    expect(activeWebMinimum(t, "2026-12-14")).toBeNull();
    expect(activeWebMinimum(t, "2026-12-15")).toBe(200);
    expect(activeWebMinimum(t, "2027-01-11")).toBe(200);
    expect(activeWebMinimum(t, "2027-01-12")).toBeNull();
    expect(activeWebMinimum({ ...t, enabled: false }, "2026-12-20")).toBeNull();
  });
  test("الرسالة بالمبلغ الناقص", () => {
    expect(belowMinimumMessage(200, 150)).toContain("باقي لك 50 درهم");
  });
});

let seq = 0;
const o = (p: Partial<OrderFact>): OrderFact => {
  seq += 1;
  return {
    id: seq, orderNumber: `T${seq}`, status: "delivered", source: "website", createdAt: `${p.day ?? "2026-12-01"}T10:00:00Z`,
    day: "2026-12-01", itemsCents: 30_000, cogsCents: 20_000, fullSnapshot: true, deliveryFeeCents: 0, deliveryCostCents: null,
    deliveryCostSource: null, archived: false, customerName: "", cityRaw: "", phoneKey: `06${String(40_000_000 + seq)}`, phoneRaw: "",
    cancellationReason: null, ...p,
  };
};

describe("قياس الأثر", () => {
  test("قبل التشغيل: محاكاة آخر 28 يوماً على طلبيات الموقع تحت الحد", () => {
    const orders = [
      o({ day: "2026-12-01", itemsCents: 15_000, cogsCents: 10_000 }),
      o({ day: "2026-12-02", itemsCents: 15_000, status: "cancelled", cancellationReason: "wholesale_minimum_not_met" }),
      o({ day: "2026-12-03", itemsCents: 50_000 }),
      o({ day: "2026-12-03", itemsCents: 10_000, source: "whatsapp" }),
      o({ day: "2026-10-01", itemsCents: 10_000 }),
    ];
    const r = trialImpact({ orders, thresholdMad: 200, startedOn: null, endsOn: null, today: "2026-12-13" });
    expect(r.mode).toBe("simulation");
    if (r.mode !== "simulation") return;
    expect(r.window.websiteOrders).toBe(3);
    expect(r.window.websiteBelowThreshold).toBe(2);
    expect(r.belowDelivered).toBe(1);
    expect(r.belowGrossProfitCents).toBe(5_000);
    expect(r.belowCancelled).toBe(1);
  });

  test("خلال التجربة: فترة مساوية قبلها مباشرة", () => {
    const r = trialImpact({ orders: [], thresholdMad: 200, startedOn: "2026-12-15", endsOn: "2027-01-11", today: "2026-12-24" });
    expect(r.mode).toBe("trial");
    if (r.mode !== "trial") return;
    expect(r.elapsedDays).toBe(10);
    expect(r.totalDays).toBe(28);
    expect([r.before.from, r.before.to]).toEqual(["2026-12-05", "2026-12-14"]);
  });

  test("زبائن جدد: أول تسليم على الإطلاق داخل الفترة", () => {
    const k = "0611110000";
    const orders = [o({ phoneKey: k, day: "2026-11-01" }), o({ phoneKey: k, day: "2026-12-05" }), o({ day: "2026-12-06" })];
    const s = windowStats(orders, "2026-12-01", "2026-12-31", 20_000);
    expect(s.newWebsiteCustomers).toBe(1);
  });
});
