import "server-only";
import { sql } from "@/lib/db";
import { loadOrderFacts } from "@/lib/crm/data";
import { casablancaToday } from "@/lib/crm/facts";
import { buildMonth, goalProgress, monthOf, type MonthOperational } from "@/lib/finance/operational";
import { toCents } from "@/lib/crm/facts";

/** يحمّل كل الشهور منذ أول طلبية + المصاريف + الإقفالات + هدف السنة. */
export async function loadOperationalFinance() {
  const orders = await loadOrderFacts();
  const expenseRows = await sql<{ month: string; category: string; total: string }[]>`
    select to_char(spent_on, 'YYYY-MM') as month, category, sum(amount_mad) as total
    from public.operating_expenses group by 1, 2
  `;
  const closures = await sql<{ month: string; closed_by: string; closed_at: Date }[]>`
    select to_char(month, 'YYYY-MM') as month, closed_by, closed_at from public.expense_month_closures
  `;
  const goalRow = await sql<{ value: { year?: unknown; amountMad?: unknown } }[]>`
    select value from public.settings where key = 'annual_net_profit_goal'
  `;
  const today = casablancaToday();
  const goalValue = goalRow[0]?.value ?? {};
  const goal = {
    year: Number.isInteger(Number(goalValue.year)) ? Number(goalValue.year) : 2027,
    amountMad: Number(goalValue.amountMad) > 0 ? Number(goalValue.amountMad) : 2_000_000,
  };

  const expenses = new Map<string, Record<string, number>>();
  for (const r of expenseRows) {
    const e = expenses.get(r.month) ?? {};
    e[r.category] = (e[r.category] ?? 0) + toCents(r.total);
    expenses.set(r.month, e);
  }
  const closed = new Map(closures.map((c) => [c.month, { by: c.closed_by, at: new Date(c.closed_at).toISOString() }]));

  const keys = new Set<string>([...orders.map((o) => monthOf(o.day)), ...expenses.keys(), today.slice(0, 7)]);
  const monthsByKey = new Map<string, MonthOperational>();
  for (const key of [...keys].sort()) {
    monthsByKey.set(key, buildMonth({ month: key, orders, expensesByCategory: expenses.get(key) ?? {}, closed: closed.has(key) }));
  }
  return { today, monthsByKey, closed, goal, progress: goalProgress({ goal, today, monthsByKey }) };
}

export async function setMonthClosed(month: string, close: boolean, actor: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { ok: false, error: "شهر غير صالح." };
  if (month > casablancaToday().slice(0, 7)) return { ok: false, error: "لا يمكن إقفال شهر لم يبدأ بعد." };
  if (close) {
    await sql`
      insert into public.expense_month_closures (month, closed_by) values (${`${month}-01`}, ${actor})
      on conflict (month) do update set closed_by = excluded.closed_by, closed_at = now()
    `;
  } else {
    await sql`delete from public.expense_month_closures where month = ${`${month}-01`}`;
  }
  return { ok: true };
}
