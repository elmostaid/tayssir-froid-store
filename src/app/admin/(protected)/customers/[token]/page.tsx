import { notFound, redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { loadContacts } from "@/lib/crm/data";
import { phoneKeyFromToken } from "@/lib/crm/customerToken";
import { customerProducts } from "@/lib/crm/customers";
import { contactState, CHANNEL_LABELS, OUTCOME_LABELS, buildOpportunities, OPPORTUNITY_LABELS } from "@/lib/crm/opportunities";
import { CUSTOMER_TYPE_LABELS } from "@/lib/crm/mutations";
import { followUpMessage } from "@/lib/crm/messages";
import { ORDER_STATUS_BADGE_CLASSES, ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/orderStatus";
import { orderSourceLabel } from "@/lib/orders/orderSource";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { CustomerContactButtons } from "@/components/admin/CustomerContactButtons";
import { SegmentBadge, SectionTitle, Stat, days, mad0, pct, shortDate } from "@/components/admin/crm/CrmBits";
import { ContactLogForm, CustomerProfileForm, OpportunityStateButtons } from "@/components/admin/crm/CrmForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "ملف الزبون" };

export default async function CustomerProfilePage({ params }: { params: Promise<{ token: string }> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const { token } = await params;
  const key = phoneKeyFromToken(token);
  if (!key) notFound();

  const data = await loadSection(async () => {
    const base = await loadCrmBase();
    const contacts = await loadContacts(key);
    return { base, contacts };
  }, "customer-profile");
  if (!data.ok) return <SectionUnavailable label="ملف الزبون" />;
  const { base, contacts } = data.value;
  const c = base.byKey.get(key);
  if (!c) notFound();

  const products = customerProducts(c, base.orders, base.lines, base.rules);
  const orders = base.orders.filter((o) => o.phoneKey === key).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const lastDelivered = orders.find((o) => o.status === "delivered");
  const state = contactState(contacts, base.today);
  const opp = buildOpportunities({ customers: [c], contacts, rules: base.rules, today: base.today });
  const place = base.placeOfRaw(c.cityRaw).place;
  const catTotals = new Map<string, number>();
  for (const p of products) catTotals.set(p.categoryName, (catTotals.get(p.categoryName) ?? 0) + p.salesCents);
  const cats = [...catTotals.entries()].sort((a, b) => b[1] - a[1]);
  const margin = c.salesCents ? c.grossProfitCents / c.salesCents : null;
  const usual = products.slice(0, 3).map((p) => p.name);

  return (
    <div className="mx-auto max-w-4xl pb-16">
      <Link href="/admin/customers" className="text-xs font-semibold text-brand-turquoise-dark">→ كل الزبائن</Link>

      <header className="mt-2 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-neutral-800">{c.name || "بلا اسم"}</h1>
            <p className="text-sm text-neutral-600">
              <span dir="ltr">{c.key}</span> · {c.cityRaw || "—"}
              {place && (
                <span className="text-neutral-500"> ({place.localityName ? `${place.localityName}، ` : ""}{place.cityName} · {place.regionName})</span>
              )}
            </p>
            <p className="mt-1 text-xs text-neutral-500">
              {CUSTOMER_TYPE_LABELS[(c.profile?.customerType ?? "unknown") as keyof typeof CUSTOMER_TYPE_LABELS] ?? "غير محدّد"}
              {" · "}أول مصدر: {orderSourceLabel(c.firstSource)}
            </p>
          </div>
          <SegmentBadge segment={c.segment} vip={c.vip} />
        </div>
        {c.profile?.doNotContact && (
          <p className="mt-2 rounded-lg bg-red-50 p-2 text-xs font-semibold text-red-800">«لا تتصل» مفعّل لهذا الزبون.</p>
        )}
        {opp.items[0] && (
          <p className="mt-2 rounded-lg bg-brand-orange-tint p-2 text-xs text-neutral-800">
            <b>فرصة:</b> {OPPORTUNITY_LABELS[opp.items[0].kind]} — {opp.items[0].reason}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <div className="min-w-56 flex-1">
            <CustomerContactButtons phone={c.key} message={followUpMessage(c.name, usual)} />
          </div>
          {lastDelivered && (
            <Link
              href={`/admin/orders/new?reorder=${lastDelivered.id}`}
              className="inline-flex min-h-11 items-center justify-center rounded-full bg-brand-orange px-4 text-sm font-semibold text-white"
            >
              أعد الطلبية ({lastDelivered.orderNumber})
            </Link>
          )}
        </div>
        <p className="mt-1 text-[11px] text-neutral-500">زر واتساب يفتح المحادثة برسالة مقترحة — أنت من يقرأها ويرسلها.</p>
      </header>

      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="المبيعات المحققة" value={mad0(c.salesCents)} tone="orange" />
        <Stat label="الربح الخام" value={mad0(c.grossProfitCents)} note={`هامش ${pct(margin)}${c.approximateProfitOrders ? ` · ${c.approximateProfitOrders} بتكلفة تقديرية` : ""}`} />
        <Stat label="متوسط الطلبية" value={mad0(c.avgOrderCents)} />
        <Stat label="طلبيات مسلّمة" value={c.delivered} note={`${c.visits} زيارة شراء`} />
        <Stat label="يشتري كل" value={c.avgGapDays === null ? "—" : days(c.avgGapDays)} note={c.expectedNextDay ? `المتوقع ${shortDate(c.expectedNextDay)}` : "يلزم زيارتان"} />
        <Stat label="آخر تسليم" value={shortDate(c.lastDeliveredDay)} note={c.daysSinceLastDelivered !== null ? `منذ ${days(c.daysSinceLastDelivered)}` : undefined} />
        <Stat label="أول / آخر طلبية" value={`${shortDate(c.firstOrderDay)}`} note={`آخر: ${shortDate(c.lastOrderDay)}`} />
        <Stat
          label="جارية / ملغاة / مرتجعة"
          value={`${c.open} / ${c.cancelled} / ${c.returned}`}
          tone={c.open ? "amber" : undefined}
          note={c.shipped ? `مرسلة غير مسوّاة: ${mad0(c.shippedSalesCents)}` : undefined}
        />
      </dl>
      {(c.names.length > 1 || c.cities.length > 1) && (
        <p className="mt-2 text-xs text-neutral-500">
          {c.names.length > 1 && <>أسماء استُعملت: {c.names.join(" · ")}. </>}
          {c.cities.length > 1 && <>مدن: {c.cities.join(" · ")}.</>}
        </p>
      )}

      <SectionTitle>المنتجات التي اشتراها</SectionTitle>
      {cats.length > 0 && (
        <p className="mt-2 text-xs text-neutral-600">
          {cats.map(([name, cents]) => `${name} ${pct(c.salesCents ? cents / c.salesCents : null)}`).join(" · ")}
        </p>
      )}
      {products.length === 0 ? (
        <p className="mt-2 text-sm text-neutral-500">لا مشتريات مسلّمة بعد.</p>
      ) : (
        <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
          {products.slice(0, 20).map((p) => (
            <li key={`${p.productId}-${p.sku}`} className="flex items-center justify-between gap-2 p-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-semibold text-neutral-800">{p.name}</p>
                <p className="text-[11px] text-neutral-500" dir="auto">{p.sku} · {p.categoryName}</p>
              </div>
              <div className="shrink-0 text-left text-xs tabular-nums">
                <p className="font-bold">{mad0(p.salesCents)}</p>
                <p className="text-neutral-500">{p.quantity} قطعة{p.visits > 1 ? ` · ${p.visits} مرات` : ""}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      <SectionTitle>الطلبيات</SectionTitle>
      <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
        {orders.map((o) => (
          <li key={o.id} className="flex items-center justify-between gap-2 p-2 text-sm">
            <Link href={`/admin/orders/${o.id}`} className="min-w-0">
              <span className="font-semibold text-brand-turquoise-dark" dir="ltr">{o.orderNumber}</span>
              <span className="mr-2 text-xs text-neutral-500">{shortDate(o.day)} · {orderSourceLabel(o.source)}{o.archived ? " · مؤرشفة" : ""}</span>
            </Link>
            <span className="flex shrink-0 items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ORDER_STATUS_BADGE_CLASSES[o.status as OrderStatus] ?? ""}`}>
                {ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status}
              </span>
              <span className="tabular-nums">{mad0(o.itemsCents)}</span>
              {o.status === "delivered" && (
                <Link href={`/admin/orders/new?reorder=${o.id}`} className="text-[11px] font-semibold text-brand-orange underline">أعد</Link>
              )}
            </span>
          </li>
        ))}
      </ul>

      <SectionTitle tone="orange">التواصل</SectionTitle>
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <ContactLogForm token={token} />
          <OpportunityStateButtons token={token} closed={Boolean(state.closedOn)} />
          {(state.nextFollowUpOn || state.snoozedUntil || state.closedOn) && (
            <p className="text-xs text-neutral-600">
              {state.nextFollowUpOn && <>المتابعة المقبلة: {shortDate(state.nextFollowUpOn)}. </>}
              {state.snoozedUntil && <>مؤجَّلة حتى {shortDate(state.snoozedUntil)}. </>}
              {state.closedOn && <>الفرصة مغلقة منذ {shortDate(state.closedOn)}.</>}
            </p>
          )}
        </div>
        <ul className="divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white text-sm">
          {state.history.length === 0 && <li className="p-3 text-xs text-neutral-500">لا تواصل مسجَّل بعد.</li>}
          {state.history.slice(0, 30).map((r) => (
            <li key={r.id} className="p-2">
              <p className="text-xs text-neutral-500">{shortDate(r.day)} · {r.createdBy}</p>
              <p className="text-neutral-800">
                {r.kind === "contact" && r.channel && r.outcome && <>{CHANNEL_LABELS[r.channel]}: <b>{OUTCOME_LABELS[r.outcome]}</b></>}
                {r.kind === "snooze" && <>أُجّلت حتى {shortDate(r.nextFollowUpOn)}</>}
                {r.kind === "close" && <>أُغلقت الفرصة</>}
                {r.kind === "reopen" && <>أُعيد فتح الفرصة</>}
                {r.kind === "contact" && r.nextFollowUpOn && <span className="text-xs text-neutral-500"> · متابعة {shortDate(r.nextFollowUpOn)}</span>}
              </p>
              {r.note && <p className="text-xs text-neutral-600">{r.note}</p>}
            </li>
          ))}
        </ul>
      </div>

      <SectionTitle>الملف والملاحظات</SectionTitle>
      <div className="mt-2 rounded-xl border border-neutral-200 bg-white p-3">
        <CustomerProfileForm
          token={token}
          customerType={c.profile?.customerType ?? "unknown"}
          vipOverride={c.profile?.vipOverride ?? null}
          notes={c.profile?.notes ?? ""}
          doNotContact={c.profile?.doNotContact ?? false}
          vipAuto={c.vipAuto}
          typeLabels={CUSTOMER_TYPE_LABELS}
        />
        {c.profile && <p className="mt-2 text-[11px] text-neutral-500">آخر تعديل: {c.profile.updatedBy}</p>}
      </div>
    </div>
  );
}
