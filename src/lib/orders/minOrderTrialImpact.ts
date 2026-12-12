import { addDays, daysBetween, inRange, type OrderFact } from "@/lib/crm/facts";

/**
 * قياس أثر تجربة الحد الأدنى — نقي.
 *
 * نقارن فترة التجربة بفترة مساوية قبلها مباشرة، على طلبيات **الموقع** وحدها
 * (حيث يُطبَّق الحد)، ونعرض واتساب للمرجع (قد ينتقل إليه بعض الزبائن).
 * قبل التشغيل: محاكاة على آخر 28 يوماً — كم طلبية موقع كانت تحت الحد،
 * وماذا كان مصيرها وربحها.
 */

export type WindowStats = {
  from: string;
  to: string;
  websiteOrders: number;
  websiteDelivered: number;
  websiteSalesCents: number;
  websiteGrossProfitCents: number;
  websiteCancelled: number;
  websiteCancelledWholesaleMinimum: number;
  websiteBelowThreshold: number;
  whatsappOrders: number;
  whatsappDelivered: number;
  /** زبائن أول تسليم لهم على الإطلاق في الفترة، جاؤوا عبر الموقع. */
  newWebsiteCustomers: number;
  /** نفس الشيء عبر كل القنوات. */
  newCustomersAllChannels: number;
};

export function windowStats(orders: OrderFact[], from: string, to: string, thresholdCents: number): WindowStats {
  const range = { from, to };
  const firstDelivered = new Map<string, OrderFact>();
  for (const o of [...orders].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))) {
    if (o.status === "delivered" && o.phoneKey && !firstDelivered.has(o.phoneKey)) firstDelivered.set(o.phoneKey, o);
  }
  const s: WindowStats = {
    from, to, websiteOrders: 0, websiteDelivered: 0, websiteSalesCents: 0, websiteGrossProfitCents: 0,
    websiteCancelled: 0, websiteCancelledWholesaleMinimum: 0, websiteBelowThreshold: 0,
    whatsappOrders: 0, whatsappDelivered: 0, newWebsiteCustomers: 0, newCustomersAllChannels: 0,
  };
  for (const o of orders) {
    if (!inRange(o.day, range)) continue;
    if (o.source === "website") {
      s.websiteOrders += 1;
      if (o.itemsCents < thresholdCents) s.websiteBelowThreshold += 1;
      if (o.status === "delivered") {
        s.websiteDelivered += 1;
        s.websiteSalesCents += o.itemsCents;
        s.websiteGrossProfitCents += o.itemsCents - o.cogsCents;
      }
      if (o.status === "cancelled") {
        s.websiteCancelled += 1;
        if (o.cancellationReason === "wholesale_minimum_not_met") s.websiteCancelledWholesaleMinimum += 1;
      }
    } else {
      s.whatsappOrders += 1;
      if (o.status === "delivered") s.whatsappDelivered += 1;
    }
  }
  for (const first of firstDelivered.values()) {
    if (!inRange(first.day, range)) continue;
    s.newCustomersAllChannels += 1;
    if (first.source === "website") s.newWebsiteCustomers += 1;
  }
  return s;
}

export type TrialImpact =
  | { mode: "simulation"; window: WindowStats; belowDelivered: number; belowGrossProfitCents: number; belowCancelled: number }
  | { mode: "trial"; trial: WindowStats; before: WindowStats; elapsedDays: number; totalDays: number };

export function trialImpact(input: {
  orders: OrderFact[];
  thresholdMad: number;
  startedOn: string | null;
  endsOn: string | null;
  today: string;
}): TrialImpact {
  const threshold = Math.round(input.thresholdMad * 100);
  if (!input.startedOn || input.startedOn > input.today) {
    const from = addDays(input.today, -27);
    const window = windowStats(input.orders, from, input.today, threshold);
    const below = input.orders.filter(
      (o) => o.source === "website" && inRange(o.day, { from, to: input.today }) && o.itemsCents < threshold
    );
    return {
      mode: "simulation",
      window,
      belowDelivered: below.filter((o) => o.status === "delivered").length,
      belowGrossProfitCents: below.filter((o) => o.status === "delivered").reduce((s, o) => s + o.itemsCents - o.cogsCents, 0),
      belowCancelled: below.filter((o) => o.status === "cancelled").length,
    };
  }
  const end = input.endsOn && input.endsOn < input.today ? input.endsOn : input.today;
  const elapsedDays = daysBetween(input.startedOn, end) + 1;
  const totalDays = input.endsOn ? daysBetween(input.startedOn, input.endsOn) + 1 : elapsedDays;
  const beforeTo = addDays(input.startedOn, -1);
  const beforeFrom = addDays(beforeTo, -(elapsedDays - 1));
  return {
    mode: "trial",
    trial: windowStats(input.orders, input.startedOn, end, threshold),
    before: windowStats(input.orders, beforeFrom, beforeTo, threshold),
    elapsedDays,
    totalDays,
  };
}
