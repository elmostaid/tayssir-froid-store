import { inRange, isOpenStatus, type DayRange, type LineFact, type OrderFact } from "@/lib/crm/facts";
import type { Customer } from "@/lib/crm/customers";
import { matchPlace, placeByCode, rawPlaceKey, REGION_ORDER, REGIONS, type MatchStatus, type Place, type RegionCode } from "@/lib/geo/places";

/**
 * التحليل الجغرافي — دالة نقية فوق الوقائع.
 *
 * ## التعريفات (تظهر كما هي في الواجهة)
 *
 * - **المبيعات والربح الخام**: الطلبيات المسلّمة في الفترة فقط.
 * - **نجاح التسليم** = مسلّمة ÷ (مسلّمة + مرتجعة): من الطرود التي أُرسلت
 *   وانتهت، كم وصل. الإلغاء قبل الإرسال لا يدخل هنا — له نسبته الخاصة
 *   (ملغاة ÷ كل الطلبيات)، لأن أغلب الإلغاء قرارنا لا رفض الزبون.
 * - **الزبائن**: أرقام مختلفة طلبت من المنطقة في الفترة (أي حالة).
 * - **جدد**: أول تسليم لهم على الإطلاق وقع في الفترة.
 * - **متكررون**: مشترون في الفترة لهم زيارتان أو أكثر في كل تاريخهم.
 * - **التوصيل**: تكلفة معروفة فقط (فاتورة الناقل، وإلا المدخلة يدوياً)،
 *   مع عدد الطلبيات التي لها رقم. ما لا رقم له لا يُقدَّر.
 *
 * الطلبية تُنسب لمكان حسب كتابة مدينتها، عبر القاموس، ثم قرار المراجعة
 * اليدوية إن وُجد (يغلب القاموس). الغامض والمجهول = «غير محدّد».
 */

export type AliasDecision = { status: "confirmed" | "unknown"; placeCode: string | null };

export type ResolvedPlace = {
  rawKey: string;
  match: MatchStatus;
  decided: boolean;
  place: Place | null;
};

export function resolvePlace(raw: string, aliases: Map<string, AliasDecision>): ResolvedPlace {
  const rawKey = rawPlaceKey(raw);
  const decision = aliases.get(rawKey);
  if (decision) {
    return { rawKey, match: matchPlace(raw).status, decided: true, place: decision.status === "confirmed" ? placeByCode(decision.placeCode) : null };
  }
  const m = matchPlace(raw);
  return { rawKey, match: m.status, decided: false, place: m.place };
}

export const UNKNOWN_CODE = "unknown";

export type GeoMetrics = {
  orders: number;
  delivered: number;
  shipped: number;
  open: number;
  cancelled: number;
  returned: number;
  salesCents: number;
  grossProfitCents: number;
  customers: number;
  buyers: number;
  newCustomers: number;
  repeatCustomers: number;
  loyalCustomers: number;
  deliveryKnownOrders: number;
  deliveryCostCents: number;
  deliveryFeeOnKnownCents: number;
  /** تكلفة التوصيل المعروفة للمرتجعات (خسارة كاملة: لا رسوم تُحصّل). */
  returnLossCents: number;
  aovCents: number | null;
  successRate: number | null;
  cancelRate: number | null;
};

export type GeoRow = {
  level: "region" | "city" | "locality";
  code: string;
  name: string;
  regionCode: RegionCode | typeof UNKNOWN_CODE;
  metrics: GeoMetrics;
  topCategories: { name: string; salesCents: number }[];
  topProducts: { productId: number | null; name: string; sku: string; salesCents: number; quantity: number }[];
  children: GeoRow[];
};

export type GeoFilters = {
  range: DayRange;
  regionCode?: string | null;
  cityCode?: string | null;
  categoryId?: number | null;
};

type Acc = {
  orderIds: Set<number>;
  m: GeoMetrics;
  customers: Set<string>;
  buyers: Set<string>;
  cats: Map<string, number>;
  prods: Map<string, { productId: number | null; name: string; sku: string; salesCents: number; quantity: number }>;
};

function emptyAcc(): Acc {
  return {
    orderIds: new Set(),
    customers: new Set(),
    buyers: new Set(),
    cats: new Map(),
    prods: new Map(),
    m: {
      orders: 0, delivered: 0, shipped: 0, open: 0, cancelled: 0, returned: 0, salesCents: 0, grossProfitCents: 0,
      customers: 0, buyers: 0, newCustomers: 0, repeatCustomers: 0, loyalCustomers: 0,
      deliveryKnownOrders: 0, deliveryCostCents: 0, deliveryFeeOnKnownCents: 0, returnLossCents: 0,
      aovCents: null, successRate: null, cancelRate: null,
    },
  };
}

export type GeoOrder = { order: OrderFact; place: ResolvedPlace };

export type GeoReport = {
  regions: GeoRow[];
  total: GeoRow;
  /** طلبيات الفترة بعد الفلاتر، مع مكان كل منها — لصفحة التفاصيل. */
  orders: GeoOrder[];
};

function finish(acc: Acc, customersByKey: Map<string, Customer>, range: DayRange): GeoMetrics {
  const m = { ...acc.m };
  m.customers = acc.customers.size;
  m.buyers = acc.buyers.size;
  for (const key of acc.buyers) {
    const c = customersByKey.get(key);
    if (!c) continue;
    if (c.firstDeliveredDay && inRange(c.firstDeliveredDay, range)) m.newCustomers += 1;
    if (c.visits >= 2) m.repeatCustomers += 1;
    if (c.segment === "loyal") m.loyalCustomers += 1;
  }
  m.aovCents = m.delivered ? Math.round(m.salesCents / m.delivered) : null;
  m.successRate = m.delivered + m.returned ? m.delivered / (m.delivered + m.returned) : null;
  m.cancelRate = m.orders ? m.cancelled / m.orders : null;
  return m;
}

export function buildGeoReport(input: {
  orders: OrderFact[];
  lines: LineFact[];
  customersByKey: Map<string, Customer>;
  aliases: Map<string, AliasDecision>;
  filters: GeoFilters;
}): GeoReport {
  const { filters } = input;
  const placeCache = new Map<string, ResolvedPlace>();
  const placeOf = (raw: string) => {
    let p = placeCache.get(raw);
    if (!p) {
      p = resolvePlace(raw, input.aliases);
      placeCache.set(raw, p);
    }
    return p;
  };

  const linesByOrder = new Map<number, LineFact[]>();
  for (const l of input.lines) {
    const list = linesByOrder.get(l.orderId);
    if (list) list.push(l);
    else linesByOrder.set(l.orderId, [l]);
  }

  const accs = new Map<string, Acc>();
  const meta = new Map<string, { level: GeoRow["level"]; name: string; regionCode: GeoRow["regionCode"]; parent: string | null }>();
  const total = emptyAcc();
  const selected: GeoOrder[] = [];

  const touch = (code: string, info: { level: GeoRow["level"]; name: string; regionCode: GeoRow["regionCode"]; parent: string | null }) => {
    if (!accs.has(code)) {
      accs.set(code, emptyAcc());
      meta.set(code, info);
    }
    return accs.get(code)!;
  };

  for (const o of input.orders) {
    if (!inRange(o.day, filters.range)) continue;
    const resolved = placeOf(o.cityRaw);
    const place = resolved.place;
    const regionCode = place?.regionCode ?? UNKNOWN_CODE;
    if (filters.regionCode && filters.regionCode !== regionCode) continue;
    if (filters.cityCode && filters.cityCode !== (place?.cityCode ?? UNKNOWN_CODE)) continue;

    const orderLines = linesByOrder.get(o.id) ?? [];
    const scoped = filters.categoryId ? orderLines.filter((l) => l.categoryId === filters.categoryId) : orderLines;
    if (filters.categoryId && scoped.length === 0) continue;
    selected.push({ order: o, place: resolved });

    const regionKey = `r:${regionCode}`;
    const cityKey = place ? `c:${place.cityCode}` : `c:${UNKNOWN_CODE}`;
    const locKey = place ? `l:${place.localityCode ?? place.cityCode}` : `l:${UNKNOWN_CODE}`;
    const targets = [
      total,
      touch(regionKey, { level: "region", name: place ? place.regionName : "غير محدّد", regionCode, parent: null }),
      touch(cityKey, { level: "city", name: place ? place.cityName : "غير محدّد", regionCode, parent: regionKey }),
      touch(locKey, {
        level: "locality",
        name: place ? place.localityName ?? `${place.cityName} (المركز)` : "غير محدّد",
        regionCode,
        parent: cityKey,
      }),
    ];

    const delivered = o.status === "delivered";
    const sales = filters.categoryId ? scoped.reduce((s, l) => s + l.salesCents, 0) : o.itemsCents;
    const cogs = filters.categoryId ? scoped.reduce((s, l) => s + l.cogsCents, 0) : o.cogsCents;
    for (const acc of targets) {
      const m = acc.m;
      m.orders += 1;
      if (o.phoneKey) acc.customers.add(o.phoneKey);
      if (o.status === "cancelled") m.cancelled += 1;
      else if (o.status === "returned") {
        m.returned += 1;
        if (o.deliveryCostCents !== null) m.returnLossCents += o.deliveryCostCents;
      } else if (isOpenStatus(o.status)) {
        m.open += 1;
        if (o.status === "shipped") m.shipped += 1;
      }
      if (delivered) {
        m.delivered += 1;
        m.salesCents += sales;
        m.grossProfitCents += sales - cogs;
        if (o.phoneKey) acc.buyers.add(o.phoneKey);
        if (o.deliveryCostCents !== null) {
          m.deliveryKnownOrders += 1;
          m.deliveryCostCents += o.deliveryCostCents;
          m.deliveryFeeOnKnownCents += o.deliveryFeeCents;
        }
        for (const l of scoped) {
          acc.cats.set(l.categoryName, (acc.cats.get(l.categoryName) ?? 0) + l.salesCents);
          const k = l.productId !== null ? `p${l.productId}` : `s${l.sku}`;
          const p = acc.prods.get(k) ?? { productId: l.productId, name: l.name, sku: l.sku, salesCents: 0, quantity: 0 };
          p.salesCents += l.salesCents;
          p.quantity += l.quantity;
          acc.prods.set(k, p);
        }
      }
    }
  }

  const toRow = (code: string): GeoRow => {
    const acc = accs.get(code)!;
    const info = meta.get(code)!;
    return {
      level: info.level,
      code: code.slice(2),
      name: info.name,
      regionCode: info.regionCode,
      metrics: finish(acc, input.customersByKey, filters.range),
      topCategories: [...acc.cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, salesCents]) => ({ name, salesCents })),
      topProducts: [...acc.prods.values()].sort((a, b) => b.salesCents - a.salesCents).slice(0, 5),
      children: [...meta.entries()].filter(([, m]) => m.parent === code).map(([c]) => toRow(c)).sort(bySales),
    };
  };
  const bySales = (a: GeoRow, b: GeoRow) =>
    b.metrics.salesCents - a.metrics.salesCents || b.metrics.orders - a.metrics.orders;

  const regions = [...meta.entries()].filter(([, m]) => m.level === "region").map(([c]) => toRow(c)).sort(bySales);
  const totalRow: GeoRow = {
    level: "region",
    code: "all",
    name: "كل المغرب",
    regionCode: UNKNOWN_CODE,
    metrics: finish(total, input.customersByKey, filters.range),
    topCategories: [...total.cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, salesCents]) => ({ name, salesCents })),
    topProducts: [...total.prods.values()].sort((a, b) => b.salesCents - a.salesCents).slice(0, 5),
    children: [],
  };
  return { regions, total: totalRow, orders: selected };
}

/** يبحث عن صف في الشجرة بمستواه ورمزه. */
export function findGeoRow(report: GeoReport, level: GeoRow["level"], code: string): GeoRow | null {
  const walk = (rows: GeoRow[]): GeoRow | null => {
    for (const r of rows) {
      if (r.level === level && r.code === code) return r;
      const hit = walk(r.children);
      if (hit) return hit;
    }
    return null;
  };
  return walk(report.regions);
}

export type ReviewItem = {
  rawKey: string;
  sample: string;
  match: MatchStatus;
  decided: boolean;
  place: Place | null;
  candidates: Place[];
  orders: number;
  delivered: number;
  salesCents: number;
  lastOrderId: number;
};

/** كل كتابة مدينة مختلفة، مع حالتها — لطابور المراجعة. */
export function buildReviewQueue(orders: OrderFact[], aliases: Map<string, AliasDecision>): ReviewItem[] {
  const items = new Map<string, ReviewItem>();
  for (const o of orders) {
    const rawKey = rawPlaceKey(o.cityRaw);
    let item = items.get(rawKey);
    if (!item) {
      const m = matchPlace(o.cityRaw);
      const decision = aliases.get(rawKey);
      item = {
        rawKey,
        sample: o.cityRaw.trim(),
        match: m.status,
        decided: Boolean(decision),
        place: decision ? (decision.status === "confirmed" ? placeByCode(decision.placeCode) : null) : m.place,
        candidates: m.candidates,
        orders: 0,
        delivered: 0,
        salesCents: 0,
        lastOrderId: o.id,
      };
      items.set(rawKey, item);
    }
    item.orders += 1;
    item.lastOrderId = o.id;
    if (o.status === "delivered") {
      item.delivered += 1;
      item.salesCents += o.itemsCents;
    }
  }
  return [...items.values()].sort((a, b) => b.orders - a.orders || b.salesCents - a.salesCents);
}

export function needsReview(item: Pick<ReviewItem, "match" | "decided">): boolean {
  return !item.decided && (item.match === "ambiguous" || item.match === "unknown" || item.match === "placeholder");
}

export const MATCH_LABELS: Record<MatchStatus, string> = {
  exact: "مطابقة تامة",
  partial: "مطابقة جزئية",
  ambiguous: "غامضة (أكثر من مدينة)",
  placeholder: "بلا معنى",
  unknown: "غير معروفة",
};

export { REGIONS, REGION_ORDER };
