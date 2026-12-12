import { redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { loadContacts } from "@/lib/crm/data";
import { customerToken } from "@/lib/crm/customerToken";
import { customerProducts } from "@/lib/crm/customers";
import {
  buildOpportunities,
  CHANNEL_LABELS,
  EXCLUSION_LABELS,
  OPPORTUNITY_LABELS,
  OUTCOME_LABELS,
  type ExclusionReason,
  type OpportunityKind,
} from "@/lib/crm/opportunities";
import { followUpMessage } from "@/lib/crm/messages";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { CustomerContactButtons } from "@/components/admin/CustomerContactButtons";
import { SegmentBadge, days, mad0, shortDate } from "@/components/admin/crm/CrmBits";
import { ContactLogForm, OpportunityStateButtons } from "@/components/admin/crm/CrmForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "الفرص التجارية" };

const KIND_ORDER: OpportunityKind[] = ["follow_up", "overdue", "important_stopped", "due_soon"];
const KIND_CLASSES: Record<OpportunityKind, string> = {
  follow_up: "bg-brand-turquoise text-white",
  overdue: "bg-red-100 text-red-800",
  important_stopped: "bg-brand-orange-tint text-brand-orange-dark",
  due_soon: "bg-sky-100 text-sky-800",
};
const PAGE = 25;

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const sp = await searchParams;
  const kind = (KIND_ORDER as string[]).includes(one(sp.kind)) ? (one(sp.kind) as OpportunityKind) : null;
  const limit = Math.max(1, Number(one(sp.page)) || 1) * PAGE;

  const data = await loadSection(async () => {
    // بالتتابع: loadCrmBase يستعمل حدّ التزامن كاملاً (3) — راجع sectionData.
    const base = await loadCrmBase();
    const contacts = await loadContacts();
    return { base, contacts };
  }, "opportunities");
  if (!data.ok) {
    return (
      <div>
        <h1 className="text-xl font-bold text-neutral-800">الفرص التجارية</h1>
        <SectionUnavailable label="الفرص التجارية" />
      </div>
    );
  }
  const { base, contacts } = data.value;
  const result = buildOpportunities({ customers: base.customers, contacts, rules: base.rules, today: base.today });
  const counts = new Map<OpportunityKind, number>();
  for (const i of result.items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  const list = kind ? result.items.filter((i) => i.kind === kind) : result.items;
  const shown = list.slice(0, limit);
  const totalProfit = list.reduce((s, i) => s + i.customer.grossProfitCents, 0);
  const excludedTotal = Object.values(result.excluded).reduce((a, b) => a + b, 0);
  const chip = (active: boolean) =>
    `inline-flex min-h-9 items-center rounded-full border px-3 text-xs font-semibold ${active ? "border-brand-turquoise bg-brand-turquoise text-white" : "border-neutral-300 bg-white text-neutral-700"}`;

  return (
    <div className="mx-auto max-w-4xl pb-16">
      <h1 className="text-xl font-bold text-neutral-800">الفرص التجارية</h1>
      <p className="mt-1 text-xs leading-relaxed text-neutral-500">
        زبائن يستحقون تواصلاً اليوم، مرتبون حسب الربح المتوقع وولائهم وتأخرهم. <b>لا يُرسل أي شيء تلقائياً</b>: أنت من يتصل أو يكتب، ثم تسجّل النتيجة.
        مستبعَد تلقائياً: من لديه طلبية جارية، المؤجَّل، المغلق، ومن تواصلنا معه خلال {base.rules.contactCooldownDays} أيام.
      </p>

      <nav className="mt-3 flex flex-wrap gap-2" aria-label="نوع الفرصة">
        <Link href="/admin/opportunities" className={chip(!kind)}>الكل · {result.items.length}</Link>
        {KIND_ORDER.map((k) => (
          <Link key={k} href={`/admin/opportunities?kind=${k}`} className={chip(kind === k)}>
            {OPPORTUNITY_LABELS[k]} · {counts.get(k) ?? 0}
          </Link>
        ))}
      </nav>
      <p className="mt-2 text-xs text-neutral-600">
        {list.length} فرصة · ربحهم الخام التاريخي {mad0(totalProfit)}
        {excludedTotal > 0 && (
          <>
            {" "}· مستبعد: {(Object.entries(result.excluded) as [ExclusionReason, number][])
              .filter(([, n]) => n > 0)
              .map(([r, n]) => `${EXCLUSION_LABELS[r]} ${n}`)
              .join("، ")}
          </>
        )}
      </p>

      <ol className="mt-3 flex flex-col gap-3">
        {shown.map((item, index) => {
          const c = item.customer;
          const token = customerToken(c.key);
          const usual = customerProducts(c, base.orders, base.lines, base.rules).slice(0, 3);
          const last = item.state.lastContact;
          const lastDelivered = base.orders
            .filter((o) => o.phoneKey === c.key && o.status === "delivered")
            .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
          return (
            <li key={c.key} className="rounded-xl border border-neutral-200 bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] text-neutral-500">#{index + 1} · أولوية {item.score}</p>
                  <Link href={`/admin/customers/${token}`} className="block break-words font-bold text-neutral-800 hover:underline">
                    {c.name || "بلا اسم"}
                  </Link>
                  <p className="truncate text-xs text-neutral-500">{c.cityRaw || "—"}</p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${KIND_CLASSES[item.kind]}`}>{OPPORTUNITY_LABELS[item.kind]}</span>
                  <SegmentBadge segment={c.segment} vip={c.vip} />
                </div>
              </div>
              <p className="mt-2 text-sm text-neutral-800">{item.reason}</p>
              <p className="mt-1 text-xs text-neutral-600">
                مبيعات {mad0(c.salesCents)} · ربح {mad0(c.grossProfitCents)} · {c.delivered} تسليم · آخر تسليم {shortDate(c.lastDeliveredDay)}
                {c.avgGapDays !== null && ` · يشتري كل ${days(c.avgGapDays)}`}
              </p>
              {usual.length > 0 && (
                <p className="mt-1 text-xs text-neutral-600">
                  <b>يشتري عادة:</b> {usual.map((p) => `${p.name}${p.visits > 1 ? ` (${p.visits}×)` : ""}`).join(" · ")}
                </p>
              )}
              {last && last.channel && last.outcome && (
                <p className="mt-1 text-[11px] text-neutral-500">
                  آخر تواصل {shortDate(last.day)}: {CHANNEL_LABELS[last.channel]} — {OUTCOME_LABELS[last.outcome]}
                  {last.note ? ` («${last.note}»)` : ""}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <div className="min-w-56 flex-1">
                  <CustomerContactButtons phone={c.key} message={followUpMessage(c.name, usual.map((p) => p.name))} />
                </div>
                {lastDelivered && (
                  <Link href={`/admin/orders/new?reorder=${lastDelivered.id}`} className="inline-flex min-h-11 items-center rounded-full border border-brand-orange px-4 text-sm font-semibold text-brand-orange">
                    أعد الطلبية
                  </Link>
                )}
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <ContactLogForm token={token} compact />
                <OpportunityStateButtons token={token} />
              </div>
            </li>
          );
        })}
      </ol>
      {list.length === 0 && <p className="mt-6 text-sm text-neutral-500">لا فرص في هذا القسم الآن.</p>}
      {shown.length < list.length && (
        <div className="mt-4 text-center">
          <Link href={`/admin/opportunities?${kind ? `kind=${kind}&` : ""}page=${limit / PAGE + 1}`} className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 bg-white px-5 text-sm font-semibold text-neutral-700">
            عرض المزيد ({list.length - shown.length})
          </Link>
        </div>
      )}
    </div>
  );
}
