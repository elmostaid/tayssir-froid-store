import { describe, expect, test } from "vitest";
import { matchPlace, rawPlaceKey, placeByCode, allPlaces } from "@/lib/geo/places";
import { buildGeoReport, buildReviewQueue, findGeoRow, needsReview, resolvePlace, type AliasDecision } from "@/lib/geo/geoReport";
import { buildCustomers } from "@/lib/crm/customers";
import { DEFAULT_CRM_RULES } from "@/lib/crm/rules";
import type { LineFact, OrderFact } from "@/lib/crm/facts";

describe("قراءة كتابات المدن", () => {
  test.each([
    ["تطوان", "exact", "tetouan", null],
    ["Tanger", "exact", "tanger", null],
    ["  طنجة  ", "exact", "tanger", null],
    ["الفنيدق", "exact", "fnideq", null],
    ["لفنيدق", "exact", "fnideq", null],
    ["Al Hoceima", "partial", "hoceima", null],
    ["فاس بنسودا", "partial", "fes", null],
    ["تازارين زاكورة", "partial", "zagora", "zagora.tazarine"],
    ["جماعة القباب إقليم خنيفرة", "partial", "khenifra", "khenifra.kbab"],
    ["جرف الملحة", "exact", "sidikacem", "sidikacem.jorfmelha"],
    ["رباط الخير", "exact", "sefrou", "sefrou.ribatelkheir"],
    ["الوطية طانطان", "partial", "tantan", "tantan.elouatia"],
    ["كلميمة", "exact", "errachidia", "errachidia.goulmima"],
    ["كلميم", "exact", "guelmim", null],
  ])("%s ← %s %s", (raw, status, city, locality) => {
    const m = matchPlace(raw);
    expect(m.status).toBe(status);
    expect(m.place?.cityCode).toBe(city);
    expect(m.place?.localityCode ?? null).toBe(locality);
  });

  test("كتابة تذكر مدينتين مختلفتين غامضة ولا تُنسب لأي منهما", () => {
    const m = matchPlace("الرباط تمارة قرب المسجد");
    expect(m.status).toBe("ambiguous");
    expect(m.place).toBeNull();
    expect(m.candidates.map((c) => c.cityCode).sort()).toEqual(["rabat", "temara"]);
  });

  test("قيم بلا معنى ومجهولة", () => {
    for (const raw of ["المغرب", "Maroc", "352", ".....", "Bv", "", null]) expect(matchPlace(raw).status).toBe("placeholder");
    expect(matchPlace("قرية لا يعرفها القاموس").status).toBe("unknown");
  });

  test("لا مطابقة داخل كلمة أخرى", () => {
    expect(matchPlace("professeur").status).toBe("unknown");
    expect(matchPlace("سلام").place?.cityCode).not.toBe("sale");
  });

  test("التطبيع: الهمزات والتاء المربوطة والترقيم", () => {
    expect(rawPlaceKey("  أزيلال. ")).toBe(rawPlaceKey("ازيلال"));
    expect(rawPlaceKey("بني انصار ( الناظور)")).toBe("بني انصار الناظور");
  });

  test("كل رموز الأماكن فريدة وتُستعاد", () => {
    const places = allPlaces();
    expect(new Set(places.map((p) => p.code)).size).toBe(places.length);
    for (const p of places) expect(placeByCode(p.code)?.code).toBe(p.code);
  });
});

let seq = 0;
function o(p: Partial<OrderFact>): OrderFact {
  seq += 1;
  return {
    id: seq, orderNumber: `T-${seq}`, status: "delivered", source: "website", createdAt: "2026-11-01T10:00:00.000Z",
    day: "2026-11-01", itemsCents: 100_000, cogsCents: 60_000, fullSnapshot: true, deliveryFeeCents: 3_500,
    deliveryCostCents: null, deliveryCostSource: null, archived: false, customerName: "س", cityRaw: "تطوان",
    phoneKey: `06${String(30_000_000 + seq)}`, phoneRaw: "", cancellationReason: null, ...p,
  };
}

describe("التقرير الجغرافي", () => {
  const rules = { ...DEFAULT_CRM_RULES };
  const make = (orders: OrderFact[], lines: LineFact[] = [], aliases = new Map<string, AliasDecision>(), filters = {}) => {
    const { byKey } = buildCustomers({ orders, lines, rules, today: "2026-12-12" });
    return buildGeoReport({ orders, lines, customersByKey: byKey, aliases, filters: { range: { from: null, to: null }, ...filters } });
  };

  test("مجموع الجهات = المجموع الكلي = مجموع الطلبيات المسلّمة", () => {
    const orders = [
      o({ cityRaw: "تطوان" }), o({ cityRaw: "طنجة", itemsCents: 250_000 }), o({ cityRaw: "وجدة" }),
      o({ cityRaw: "المغرب" }), o({ cityRaw: "تطوان", status: "cancelled" }), o({ cityRaw: "مرتيل", status: "shipped" }),
    ];
    const r = make(orders);
    const sum = (k: "salesCents" | "orders" | "delivered") => r.regions.reduce((s, x) => s + x.metrics[k], 0);
    expect(sum("salesCents")).toBe(r.total.metrics.salesCents);
    expect(r.total.metrics.salesCents).toBe(550_000);
    expect(sum("orders")).toBe(6);
    expect(findGeoRow(r, "region", "unknown")?.metrics.delivered).toBe(1);
    const tth = findGeoRow(r, "region", "tth")!;
    expect(tth.children.reduce((s, c) => s + c.metrics.salesCents, 0)).toBe(tth.metrics.salesCents);
  });

  test("نجاح التسليم = مسلّمة ÷ (مسلّمة + مرتجعة)؛ الإلغاء نسبته وحده", () => {
    const orders = [
      o({}), o({}), o({}), o({ status: "returned", deliveryCostCents: 7_000 }),
      o({ status: "cancelled" }), o({ status: "cancelled" }),
    ];
    const m = make(orders).total.metrics;
    expect(m.successRate).toBeCloseTo(3 / 4);
    expect(m.cancelRate).toBeCloseTo(2 / 6);
    expect(m.returnLossCents).toBe(7_000);
  });

  test("التوصيل: المعروف فقط، بلا تقدير", () => {
    const orders = [o({ deliveryCostCents: 4_000, deliveryFeeCents: 3_500 }), o({ deliveryCostCents: null })];
    const m = make(orders).total.metrics;
    expect(m.deliveryKnownOrders).toBe(1);
    expect(m.deliveryCostCents).toBe(4_000);
    expect(m.deliveryFeeOnKnownCents).toBe(3_500);
  });

  test("قرار المراجعة يغلب القاموس، و«غير معروفة» تبقى غير محدّدة", () => {
    const orders = [o({ cityRaw: "Agadir Massa" }), o({ cityRaw: "الجوف" })];
    expect(resolvePlace("Agadir Massa", new Map()).place).toBeNull();
    const aliases = new Map<string, AliasDecision>([
      [rawPlaceKey("Agadir Massa"), { status: "confirmed", placeCode: "chtouka.massa" }],
      [rawPlaceKey("الجوف"), { status: "unknown", placeCode: null }],
    ]);
    const r = make(orders, [], aliases);
    expect(findGeoRow(r, "locality", "chtouka.massa")?.metrics.orders).toBe(1);
    expect(findGeoRow(r, "region", "unknown")?.metrics.orders).toBe(1);
    const queue = buildReviewQueue(orders, aliases);
    expect(queue.filter(needsReview)).toHaveLength(0);
    expect(buildReviewQueue(orders, new Map()).filter(needsReview)).toHaveLength(2);
  });

  test("فلتر القسم: مبيعات القسم وحدها، والطلبيات التي تحتويه", () => {
    const a = o({ itemsCents: 100_000, cogsCents: 50_000 });
    const b = o({ itemsCents: 80_000, cogsCents: 40_000 });
    const lines: LineFact[] = [
      { orderId: a.id, productId: 1, sku: "A", name: "أ", categoryId: 7, categoryName: "سخان", quantity: 1, salesCents: 30_000, cogsCents: 10_000 },
      { orderId: a.id, productId: 2, sku: "B", name: "ب", categoryId: 8, categoryName: "غسالة", quantity: 1, salesCents: 70_000, cogsCents: 40_000 },
      { orderId: b.id, productId: 2, sku: "B", name: "ب", categoryId: 8, categoryName: "غسالة", quantity: 1, salesCents: 80_000, cogsCents: 40_000 },
    ];
    const r = make([a, b], lines, new Map(), { categoryId: 7 });
    expect(r.total.metrics.orders).toBe(1);
    expect(r.total.metrics.salesCents).toBe(30_000);
    expect(r.total.metrics.grossProfitCents).toBe(20_000);
    const all = make([a, b], lines);
    expect(all.total.topCategories[0]).toEqual({ name: "غسالة", salesCents: 150_000 });
  });

  test("فلتر الفترة والجهة", () => {
    const orders = [o({ day: "2026-10-05", cityRaw: "فاس" }), o({ day: "2026-11-05", cityRaw: "فاس" }), o({ day: "2026-11-06", cityRaw: "تطوان" })];
    expect(make(orders, [], new Map(), { range: { from: "2026-11-01", to: "2026-11-30" } }).total.metrics.orders).toBe(2);
    expect(make(orders, [], new Map(), { regionCode: "fme" }).total.metrics.orders).toBe(2);
  });

  test("الجدد والمتكررون", () => {
    const k = "0699999999";
    const orders = [o({ phoneKey: k, day: "2026-09-01" }), o({ phoneKey: k, day: "2026-11-01" }), o({ day: "2026-11-02" })];
    const r = make(orders, [], new Map(), { range: { from: "2026-11-01", to: null } });
    expect(r.total.metrics.buyers).toBe(2);
    expect(r.total.metrics.newCustomers).toBe(1);
    expect(r.total.metrics.repeatCustomers).toBe(1);
  });
});
