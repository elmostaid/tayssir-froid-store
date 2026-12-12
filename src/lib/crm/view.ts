import "server-only";
import { cache } from "react";
import {
  loadCrmRules,
  loadCustomerProfiles,
  loadLineFacts,
  loadOrderFacts,
  loadPlaceAliases,
} from "@/lib/crm/data";
import { buildCustomers, type Customer } from "@/lib/crm/customers";
import { casablancaToday } from "@/lib/crm/facts";
import { resolvePlace, UNKNOWN_CODE, type AliasDecision } from "@/lib/geo/geoReport";
import { inBatches } from "@/lib/admin/sectionData";

/**
 * كل ما تحتاجه صفحات الإدارة التجارية، محمّلاً مرة واحدة لكل طلب صفحة.
 * الاستعلامات على دفعات (حدّ التزامن في sectionData) — لا تُغرق مجمّع الاتصالات.
 */
export const loadCrmBase = cache(async () => {
  const [orders, lines, profiles] = await inBatches([loadOrderFacts, loadLineFacts, loadCustomerProfiles] as const);
  const [rules, aliasRows] = await inBatches([loadCrmRules, loadPlaceAliases] as const);
  const today = casablancaToday();
  const built = buildCustomers({ orders, lines, profiles, rules, today });
  const aliases: Map<string, AliasDecision> = new Map(
    [...aliasRows.entries()].map(([k, v]) => [k, { status: v.status, placeCode: v.placeCode }])
  );

  const placeCache = new Map<string, ReturnType<typeof resolvePlace>>();
  const placeOfRaw = (raw: string) => {
    let p = placeCache.get(raw);
    if (!p) {
      p = resolvePlace(raw, aliases);
      placeCache.set(raw, p);
    }
    return p;
  };

  const deliveredIds = new Set(orders.filter((o) => o.status === "delivered").map((o) => o.id));
  const keyOfOrder = new Map(orders.map((o) => [o.id, o.phoneKey]));
  const categoriesByKey = new Map<string, Set<string>>();
  for (const l of lines) {
    if (!deliveredIds.has(l.orderId)) continue;
    const key = keyOfOrder.get(l.orderId);
    if (!key) continue;
    const set = categoriesByKey.get(key) ?? new Set<string>();
    set.add(l.categoryName);
    categoriesByKey.set(key, set);
  }

  return {
    orders,
    lines,
    rules,
    today,
    aliases,
    ...built,
    placeOfRaw,
    regionOf: (c: Customer) => placeOfRaw(c.cityRaw).place?.regionCode ?? UNKNOWN_CODE,
    categoriesOf: (c: Customer) => categoriesByKey.get(c.key) ?? new Set<string>(),
    categoryNames: [...new Set(lines.map((l) => l.categoryName))].sort((a, b) => a.localeCompare(b, "ar")),
  };
});

export type CrmBase = Awaited<ReturnType<typeof loadCrmBase>>;
