import { redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { customerToken } from "@/lib/crm/customerToken";
import { SEGMENT_LABELS, SEGMENT_ORDER, type Segment } from "@/lib/crm/customers";
import { CUSTOMER_SORT_LABELS, filterCustomers, type CustomerSort } from "@/lib/crm/customerFilters";
import { CUSTOMER_TYPE_LABELS } from "@/lib/crm/mutations";
import { REGIONS, REGION_ORDER } from "@/lib/geo/places";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { CustomerContactButtons } from "@/components/admin/CustomerContactButtons";
import { SegmentBadge, Stat, days, mad0, shortDate } from "@/components/admin/crm/CrmBits";

export const dynamic = "force-dynamic";
export const metadata = { title: "الزبائن" };

const PAGE_SIZE = 40;

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function AdminCustomersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const sp = await searchParams;
  const q = one(sp.q);
  const seg = one(sp.seg);
  const type = one(sp.type);
  const region = one(sp.region);
  const cat = one(sp.cat);
  const sort = (Object.keys(CUSTOMER_SORT_LABELS).includes(one(sp.sort)) ? one(sp.sort) : "last_order") as CustomerSort;
  const page = Math.max(1, Number(one(sp.page)) || 1);

  const data = await loadSection(loadCrmBase, "customers");
  if (!data.ok) {
    return (
      <div>
        <h1 className="text-xl font-bold text-neutral-800">الزبائن</h1>
        <SectionUnavailable label="الزبائن" />
      </div>
    );
  }
  const base = data.value;
  const segment = seg === "vip" || (SEGMENT_ORDER as string[]).includes(seg) ? (seg as Segment | "vip") : null;
  const list = filterCustomers(
    base.customers,
    { q, segment, customerType: type || null, regionCode: region || null, categoryName: cat || null, sort },
    base
  );
  const counts = new Map<string, number>();
  for (const c of base.customers) {
    counts.set(c.segment, (counts.get(c.segment) ?? 0) + 1);
    if (c.vip) counts.set("vip", (counts.get("vip") ?? 0) + 1);
  }
  const shown = list.slice(0, page * PAGE_SIZE);
  const hrefWith = (patch: Record<string, string>) => {
    const params = new URLSearchParams();
    const all = { q, seg, type, region, cat, sort, ...patch };
    for (const [k, v] of Object.entries(all)) if (v && !(k === "sort" && v === "last_order")) params.set(k, v);
    const s = params.toString();
    return `/admin/customers${s ? `?${s}` : ""}`;
  };
  const chip = (active: boolean) =>
    `inline-flex min-h-9 items-center rounded-full border px-3 text-xs font-semibold ${active ? "border-brand-turquoise bg-brand-turquoise text-white" : "border-neutral-300 bg-white text-neutral-700"}`;
  const field = "min-h-11 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm";

  return (
    <div className="pb-16">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-neutral-800">الزبائن</h1>
        <div className="flex gap-2">
          <Link href="/admin/opportunities" className="min-h-9 rounded-full bg-brand-orange px-3 py-1.5 text-xs font-semibold text-white">
            الفرص التجارية
          </Link>
          <Link href="/admin/geography" className="min-h-9 rounded-full border border-neutral-300 px-3 py-1.5 text-xs font-semibold text-neutral-700">
            المناطق
          </Link>
        </div>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-neutral-500">
        الزبون = رقم هاتف صحيح موحّد (0612… و+212612… نفس الزبون). المبيعات والربح الخام من الطلبيات المسلّمة فقط؛ المرسلة تُعرض وحدها.
        الأرقام المتشابهة لا تُدمج أبداً تلقائياً.
      </p>

      <nav className="mt-3 flex flex-wrap gap-2" aria-label="الشرائح">
        <Link href={hrefWith({ seg: "", page: "" })} className={chip(!segment)}>
          الكل · {base.customers.length}
        </Link>
        <Link href={hrefWith({ seg: "vip", page: "" })} className={chip(segment === "vip")}>
          VIP · {counts.get("vip") ?? 0}
        </Link>
        {SEGMENT_ORDER.map((s) => (
          <Link key={s} href={hrefWith({ seg: s, page: "" })} className={chip(segment === s)}>
            {SEGMENT_LABELS[s]} · {counts.get(s) ?? 0}
          </Link>
        ))}
      </nav>

      <form action="/admin/customers" method="GET" className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
        {segment && <input type="hidden" name="seg" value={segment} />}
        <input type="search" name="q" defaultValue={q} placeholder="اسم، رقم، أو مدينة" className={`${field} lg:col-span-2`} />
        <select name="region" defaultValue={region} className={field} aria-label="الجهة">
          <option value="">كل الجهات</option>
          {REGION_ORDER.map((r) => (
            <option key={r} value={r}>{REGIONS[r]}</option>
          ))}
          <option value="unknown">غير محدّد</option>
        </select>
        <select name="cat" defaultValue={cat} className={field} aria-label="القسم">
          <option value="">كل الأقسام</option>
          {base.categoryNames.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select name="type" defaultValue={type} className={field} aria-label="نوع الزبون">
          <option value="">كل الأنواع</option>
          {Object.entries(CUSTOMER_TYPE_LABELS).map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <select name="sort" defaultValue={sort} className={field} aria-label="الترتيب">
          {Object.entries(CUSTOMER_SORT_LABELS).map(([v, l]) => (
            <option key={v} value={v}>الترتيب: {l}</option>
          ))}
        </select>
        <button type="submit" className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white lg:col-span-6 lg:justify-self-start">
          تطبيق
        </button>
      </form>

      <p className="mt-3 text-sm text-neutral-500">{list.length} زبون</p>
      {base.invalidPhoneOrders.length > 0 && (
        <p className="mt-1 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          {base.invalidPhoneOrders.length} طلبية برقم هاتف غير صالح — لا تُنسب لأي زبون حتى يُصحَّح رقمها:{" "}
          {base.invalidPhoneOrders.slice(0, 10).map((o, i) => (
            <span key={o.id}>
              {i > 0 && "، "}
              <Link href={`/admin/orders/${o.id}`} className="underline" dir="ltr">{o.orderNumber}</Link>
            </span>
          ))}
        </p>
      )}

      {/* الهاتف: بطاقات */}
      <div className="mt-3 flex flex-col gap-2 md:hidden">
        {shown.map((c) => {
          const token = customerToken(c.key);
          return (
            <div key={c.key} className="rounded-xl border border-neutral-200 bg-white p-3">
              <Link href={`/admin/customers/${token}`} className="block">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-neutral-800">{c.name || "بلا اسم"}</p>
                    <p className="truncate text-xs text-neutral-500">{c.cityRaw || "—"}</p>
                  </div>
                  <SegmentBadge segment={c.segment} vip={c.vip} />
                </div>
                <dl className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                  <Stat label="مبيعات" value={mad0(c.salesCents)} tone="orange" />
                  <Stat label="ربح خام" value={mad0(c.grossProfitCents)} />
                  <Stat label="تسليمات" value={c.delivered} note={c.open ? `${c.open} جارية` : undefined} />
                </dl>
                <p className="mt-2 text-[11px] text-neutral-500">
                  آخر طلبية {shortDate(c.lastOrderDay)}
                  {c.avgGapDays !== null && ` · يشتري كل ${days(c.avgGapDays)}`}
                  {c.topCategory && ` · ${c.topCategory}`}
                </p>
              </Link>
              <div className="mt-2">
                <CustomerContactButtons phone={c.key} size="sm" />
              </div>
            </div>
          );
        })}
      </div>

      {/* الكمبيوتر: جدول */}
      <div className="mt-3 hidden overflow-x-auto rounded-xl border border-neutral-200 bg-white md:block">
        <table className="w-full text-sm">
          <thead className="bg-neutral-50 text-xs text-neutral-600">
            <tr>
              <th className="p-2 text-right">الزبون</th>
              <th className="p-2 text-right">الشريحة</th>
              <th className="p-2 text-left">مبيعات</th>
              <th className="p-2 text-left">ربح خام</th>
              <th className="p-2 text-left">متوسط الطلبية</th>
              <th className="p-2 text-center">تسليمات</th>
              <th className="p-2 text-center">يشتري كل</th>
              <th className="p-2 text-right">أول / آخر طلبية</th>
              <th className="p-2 text-right">الصنف الأول</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {shown.map((c) => {
              const token = customerToken(c.key);
              return (
                <tr key={c.key} className="hover:bg-neutral-50">
                  <td className="p-2">
                    <Link href={`/admin/customers/${token}`} className="font-semibold text-brand-turquoise-dark hover:underline">
                      {c.name || "بلا اسم"}
                    </Link>
                    <p className="text-xs text-neutral-500">{c.cityRaw || "—"}</p>
                  </td>
                  <td className="p-2"><SegmentBadge segment={c.segment} vip={c.vip} /></td>
                  <td className="p-2 text-left tabular-nums text-brand-orange">{mad0(c.salesCents)}</td>
                  <td className="p-2 text-left tabular-nums">{mad0(c.grossProfitCents)}</td>
                  <td className="p-2 text-left tabular-nums">{mad0(c.avgOrderCents)}</td>
                  <td className="p-2 text-center tabular-nums">
                    {c.delivered}
                    {c.open > 0 && <span className="block text-[10px] text-amber-700">{c.open} جارية</span>}
                  </td>
                  <td className="p-2 text-center text-xs">{c.avgGapDays === null ? "—" : days(c.avgGapDays)}</td>
                  <td className="p-2 text-xs text-neutral-600">{shortDate(c.firstOrderDay)} ← {shortDate(c.lastOrderDay)}</td>
                  <td className="p-2 text-xs text-neutral-600">{c.topCategory ?? "—"}</td>
                  <td className="p-2"><CustomerContactButtons phone={c.key} size="sm" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {shown.length < list.length && (
        <div className="mt-4 text-center">
          <Link href={hrefWith({ page: String(page + 1) })} className="inline-flex min-h-11 items-center rounded-lg border border-neutral-300 bg-white px-5 text-sm font-semibold text-neutral-700">
            عرض المزيد ({list.length - shown.length})
          </Link>
        </div>
      )}
      {list.length === 0 && <p className="mt-6 text-sm text-neutral-500">لا يوجد زبائن مطابقون.</p>}
    </div>
  );
}
