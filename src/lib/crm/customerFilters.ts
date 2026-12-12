import type { Customer, Segment } from "@/lib/crm/customers";

/** فلاتر وترتيب قائمة الزبائن — نقية، تعمل على الزبائن المبنيين مسبقاً. */

export type CustomerSort = "last_order" | "sales" | "profit" | "orders" | "aov" | "frequency" | "silence";

export const CUSTOMER_SORT_LABELS: Record<CustomerSort, string> = {
  last_order: "آخر طلبية",
  sales: "المبيعات",
  profit: "الربح الخام",
  orders: "عدد الطلبيات المسلّمة",
  aov: "متوسط الطلبية",
  frequency: "الأكثر تكراراً (أقصر فاصل)",
  silence: "الأطول غياباً",
};

export type CustomerFilters = {
  q?: string;
  segment?: Segment | "vip" | null;
  customerType?: string | null;
  regionCode?: string | null;
  categoryName?: string | null;
  sort?: CustomerSort;
};

export type CustomerContext = {
  regionOf: (c: Customer) => string;
  categoriesOf: (c: Customer) => Set<string>;
};

const digits = (v: string) => v.replace(/\D/g, "");

export function matchesQuery(c: Customer, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  const d = digits(query);
  if (d.length >= 4) {
    // «0612…» و«+212612…» و«612…» كلها تجد نفس الزبون.
    const tail = d.startsWith("212") ? d.slice(3) : d.replace(/^0/, "");
    if (c.key.slice(1).includes(tail)) return true;
  }
  return (
    c.names.some((n) => n.toLowerCase().includes(query)) ||
    c.cities.some((city) => city.toLowerCase().includes(query))
  );
}

export function filterCustomers(list: Customer[], f: CustomerFilters, ctx: CustomerContext): Customer[] {
  const out = list.filter((c) => {
    if (f.q && !matchesQuery(c, f.q)) return false;
    if (f.segment === "vip" ? !c.vip : f.segment && c.segment !== f.segment) return false;
    if (f.customerType && (c.profile?.customerType ?? "unknown") !== f.customerType) return false;
    if (f.regionCode && ctx.regionOf(c) !== f.regionCode) return false;
    if (f.categoryName && !ctx.categoriesOf(c).has(f.categoryName)) return false;
    return true;
  });
  const sort = f.sort ?? "last_order";
  const by: Record<CustomerSort, (a: Customer, b: Customer) => number> = {
    last_order: (a, b) => (a.lastOrderDay < b.lastOrderDay ? 1 : a.lastOrderDay > b.lastOrderDay ? -1 : 0),
    sales: (a, b) => b.salesCents - a.salesCents,
    profit: (a, b) => b.grossProfitCents - a.grossProfitCents,
    orders: (a, b) => b.delivered - a.delivered,
    aov: (a, b) => (b.avgOrderCents ?? -1) - (a.avgOrderCents ?? -1),
    frequency: (a, b) => (a.avgGapDays ?? Infinity) - (b.avgGapDays ?? Infinity),
    silence: (a, b) => (b.daysSinceLastDelivered ?? -1) - (a.daysSinceLastDelivered ?? -1),
  };
  return out.sort((a, b) => by[sort](a, b) || b.salesCents - a.salesCents || a.key.localeCompare(b.key));
}
