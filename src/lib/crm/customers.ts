import {
  daysBetween,
  addDays,
  isOpenStatus,
  type LineFact,
  type OrderFact,
} from "@/lib/crm/facts";
import type { CrmRules } from "@/lib/crm/rules";

/**
 * بناء الزبائن من الطلبيات — دالة نقية تُختبر بلا قاعدة بيانات.
 *
 * زبون = كل الطلبيات ذات نفس مفتاح الهاتف. رقم غير صالح لا يُبنى منه زبون
 * (يُعدّ في `invalidPhoneOrders` ويُعرض للمراجعة). لا دمج بالتشابه أبداً.
 */

export type Segment = "prospect" | "new" | "one_time" | "regular" | "loyal" | "inactive";

export const SEGMENT_LABELS: Record<Segment, string> = {
  prospect: "محتمل (لم يتسلّم بعد)",
  new: "جديد",
  one_time: "اشترى مرة",
  regular: "متكرر",
  loyal: "دائم",
  inactive: "غير نشط",
};

export const SEGMENT_ORDER: Segment[] = ["loyal", "regular", "new", "one_time", "inactive", "prospect"];

export type CustomerProfileRow = {
  phoneKey: string;
  customerType: string;
  vipOverride: boolean | null;
  notes: string | null;
  doNotContact: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type ProductStat = {
  productId: number | null;
  sku: string;
  name: string;
  categoryName: string;
  quantity: number;
  salesCents: number;
  /** عدد الزيارات (أيام تسليم متباعدة) التي اشترى فيها هذا المنتج. */
  visits: number;
};

export type Customer = {
  key: string;
  name: string;
  names: string[];
  cityRaw: string;
  cities: string[];
  orderIds: number[];
  ordersTotal: number;
  delivered: number;
  cancelled: number;
  returned: number;
  open: number;
  shipped: number;
  openOrderNumbers: string[];
  salesCents: number;
  grossProfitCents: number;
  approximateProfitOrders: number;
  shippedSalesCents: number;
  avgOrderCents: number | null;
  firstOrderDay: string;
  lastOrderDay: string;
  firstDeliveredDay: string | null;
  lastDeliveredDay: string | null;
  visits: number;
  avgGapDays: number | null;
  expectedNextDay: string | null;
  daysSinceLastDelivered: number | null;
  firstSource: string;
  sources: string[];
  segment: Segment;
  vip: boolean;
  vipAuto: boolean;
  topCategory: string | null;
  profile: CustomerProfileRow | null;
};

export type BuildResult = {
  customers: Customer[];
  byKey: Map<string, Customer>;
  invalidPhoneOrders: OrderFact[];
};

function visitDays(days: string[], gap: number): string[] {
  const sorted = [...new Set(days)].sort();
  const out: string[] = [];
  let prev: string | null = null;
  for (const d of sorted) {
    if (prev === null || daysBetween(prev, d) >= gap) out.push(d);
    prev = d;
  }
  return out;
}

export function segmentOf(
  c: Pick<Customer, "delivered" | "visits" | "avgGapDays" | "daysSinceLastDelivered" | "firstDeliveredDay">,
  rules: CrmRules,
  today: string
): Segment {
  if (c.delivered === 0 || c.daysSinceLastDelivered === null || c.firstDeliveredDay === null) return "prospect";
  if (c.daysSinceLastDelivered > rules.inactiveDays) return "inactive";
  if (
    c.visits >= rules.loyalMinVisits ||
    (c.visits >= rules.loyalAltVisits &&
      c.avgGapDays !== null &&
      c.avgGapDays <= rules.loyalAltMaxGapDays &&
      c.daysSinceLastDelivered <= rules.loyalActiveDays)
  ) {
    return "loyal";
  }
  if (c.visits >= 2) return "regular";
  return daysBetween(c.firstDeliveredDay, today) <= rules.newMaxDays ? "new" : "one_time";
}

export function buildCustomers(input: {
  orders: OrderFact[];
  lines?: LineFact[];
  profiles?: CustomerProfileRow[];
  rules: CrmRules;
  today: string;
}): BuildResult {
  const { orders, rules, today } = input;
  const groups = new Map<string, OrderFact[]>();
  const invalidPhoneOrders: OrderFact[] = [];
  for (const o of orders) {
    if (!o.phoneKey) {
      invalidPhoneOrders.push(o);
      continue;
    }
    const list = groups.get(o.phoneKey);
    if (list) list.push(o);
    else groups.set(o.phoneKey, [o]);
  }

  const profiles = new Map((input.profiles ?? []).map((p) => [p.phoneKey, p]));

  // الصنف الأول لكل زبون (مبيعات محققة)
  const orderKey = new Map<number, string>();
  const deliveredIds = new Set<number>();
  for (const o of orders) {
    if (o.phoneKey) orderKey.set(o.id, o.phoneKey);
    if (o.status === "delivered") deliveredIds.add(o.id);
  }
  const catSales = new Map<string, Map<string, number>>();
  for (const l of input.lines ?? []) {
    if (!deliveredIds.has(l.orderId)) continue;
    const key = orderKey.get(l.orderId);
    if (!key) continue;
    const m = catSales.get(key) ?? new Map<string, number>();
    m.set(l.categoryName, (m.get(l.categoryName) ?? 0) + l.salesCents);
    catSales.set(key, m);
  }

  const customers: Customer[] = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id));
    const latestFirst = [...list].reverse();
    const delivered = list.filter((o) => o.status === "delivered");
    const openOrders = list.filter((o) => isOpenStatus(o.status));
    const visits = visitDays(delivered.map((o) => o.day), rules.visitGapDays);
    const firstDeliveredDay = delivered.length ? delivered[0].day : null;
    const lastDeliveredDay = delivered.length ? delivered[delivered.length - 1].day : null;
    const avgGapDays =
      visits.length >= 2 && firstDeliveredDay && lastDeliveredDay
        ? Math.round(daysBetween(firstDeliveredDay, lastDeliveredDay) / (visits.length - 1))
        : null;
    const salesCents = delivered.reduce((s, o) => s + o.itemsCents, 0);
    const grossProfitCents = delivered.reduce((s, o) => s + o.itemsCents - o.cogsCents, 0);
    const cats = catSales.get(key);
    const topCategory = cats ? [...cats.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null : null;
    const profile = profiles.get(key) ?? null;
    const base = {
      delivered: delivered.length,
      visits: visits.length,
      avgGapDays,
      daysSinceLastDelivered: lastDeliveredDay ? daysBetween(lastDeliveredDay, today) : null,
      firstDeliveredDay,
    };
    customers.push({
      key,
      name: latestFirst.find((o) => o.customerName.trim())?.customerName.trim() ?? "",
      names: [...new Set(latestFirst.map((o) => o.customerName.trim()).filter(Boolean))],
      cityRaw: latestFirst.find((o) => o.cityRaw.trim())?.cityRaw.trim() ?? "",
      cities: [...new Set(latestFirst.map((o) => o.cityRaw.trim()).filter(Boolean))],
      orderIds: latestFirst.map((o) => o.id),
      ordersTotal: list.length,
      cancelled: list.filter((o) => o.status === "cancelled").length,
      returned: list.filter((o) => o.status === "returned").length,
      open: openOrders.length,
      shipped: list.filter((o) => o.status === "shipped").length,
      openOrderNumbers: openOrders.map((o) => o.orderNumber),
      salesCents,
      grossProfitCents,
      approximateProfitOrders: delivered.filter((o) => !o.fullSnapshot).length,
      shippedSalesCents: list.filter((o) => o.status === "shipped").reduce((s, o) => s + o.itemsCents, 0),
      avgOrderCents: delivered.length ? Math.round(salesCents / delivered.length) : null,
      firstOrderDay: list[0].day,
      lastOrderDay: list[list.length - 1].day,
      lastDeliveredDay,
      expectedNextDay: avgGapDays !== null && lastDeliveredDay ? addDays(lastDeliveredDay, avgGapDays) : null,
      firstSource: list[0].source,
      sources: [...new Set(list.map((o) => o.source))],
      segment: segmentOf(base, rules, today),
      vip: false,
      vipAuto: false,
      topCategory,
      profile,
      ...base,
    });
  }

  // VIP تلقائي: أعلى نسبة من المشترين في الربح الخام، مع حدّ أدنى.
  const buyers = customers.filter((c) => c.delivered > 0).sort((a, b) => b.grossProfitCents - a.grossProfitCents);
  const topN = Math.max(1, Math.ceil(buyers.length * rules.vipTopShare));
  buyers.slice(0, topN).forEach((c) => {
    if (c.grossProfitCents >= rules.vipMinGrossProfitMad * 100) c.vipAuto = true;
  });
  for (const c of customers) c.vip = c.profile?.vipOverride ?? c.vipAuto;

  customers.sort((a, b) => (a.lastOrderDay < b.lastOrderDay ? 1 : a.lastOrderDay > b.lastOrderDay ? -1 : 0));
  return { customers, byKey: new Map(customers.map((c) => [c.key, c])), invalidPhoneOrders };
}

/** منتجات الزبون مرتبة: ما تكرّر في أكثر من زيارة أولاً، ثم بالمبيعات. */
export function customerProducts(
  customer: Pick<Customer, "orderIds">,
  orders: OrderFact[],
  lines: LineFact[],
  rules: Pick<CrmRules, "visitGapDays">
): ProductStat[] {
  const ids = new Set(customer.orderIds);
  const dayOf = new Map(orders.filter((o) => ids.has(o.id) && o.status === "delivered").map((o) => [o.id, o.day]));
  const stats = new Map<string, ProductStat & { days: string[] }>();
  for (const l of lines) {
    const day = dayOf.get(l.orderId);
    if (!day) continue;
    const k = l.productId !== null ? `p${l.productId}` : `s${l.sku}`;
    const s = stats.get(k) ?? {
      productId: l.productId,
      sku: l.sku,
      name: l.name,
      categoryName: l.categoryName,
      quantity: 0,
      salesCents: 0,
      visits: 0,
      days: [],
    };
    s.quantity += l.quantity;
    s.salesCents += l.salesCents;
    s.days.push(day);
    stats.set(k, s);
  }
  return [...stats.values()]
    .map(({ days, ...s }) => ({ ...s, visits: visitDays(days, rules.visitGapDays).length }))
    .sort((a, b) => b.visits - a.visits || b.salesCents - a.salesCents);
}
