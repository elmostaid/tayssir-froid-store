import { redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { buildGeoReport, buildReviewQueue, needsReview, type GeoRow } from "@/lib/geo/geoReport";
import { CITIES } from "@/lib/geo/places";
import { geoQuery, parseGeoParams } from "@/lib/geo/geoParams";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { DefinitionsNote, GeoCard, GeoFilterForm, METRIC_HEADERS, MetricCells } from "@/components/admin/crm/GeoParts";
import { mad0 } from "@/components/admin/crm/CrmBits";

export const dynamic = "force-dynamic";
export const metadata = { title: "المدن والمناطق" };

type Search = Record<string, string | string[] | undefined>;

export default async function GeographyPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const data = await loadSection(loadCrmBase, "geography");
  if (!data.ok) {
    return (
      <div>
        <h1 className="text-xl font-bold text-neutral-800">المدن والمناطق</h1>
        <SectionUnavailable label="التحليل الجغرافي" />
      </div>
    );
  }
  const base = data.value;
  const params = parseGeoParams(sp, base.today);
  const report = buildGeoReport({
    orders: base.orders,
    lines: base.lines,
    customersByKey: base.byKey,
    aliases: base.aliases,
    filters: { range: params.range, regionCode: params.region || null, cityCode: params.city || null, categoryId: params.categoryId },
  });
  const queue = buildReviewQueue(base.orders, base.aliases).filter(needsReview);
  const categories = [...new Map(base.lines.filter((l) => l.categoryId).map((l) => [l.categoryId!, l.categoryName])).entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  const cities = CITIES.filter((c) => !params.region || c.region === params.region)
    .map((c) => ({ code: c.code, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  const q = geoQuery(params);
  const detail = (row: GeoRow) => `/admin/geography/${row.level}-${row.code}${q}`;
  const t = report.total.metrics;

  // ترتيب سريع للمدن حسب الزبائن الدائمين والمتكررين (السؤال الذي يُطرح أولاً)
  const allCities = report.regions.flatMap((r) => r.children).filter((c) => c.code !== "unknown");
  const byLoyal = [...allCities]
    .filter((c) => c.metrics.repeatCustomers > 0)
    .sort((a, b) => b.metrics.loyalCustomers - a.metrics.loyalCustomers || b.metrics.repeatCustomers - a.metrics.repeatCustomers)
    .slice(0, 10);

  return (
    <div className="pb-16">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-neutral-800">المدن والمناطق</h1>
        <Link href="/admin/geography/review" className={`min-h-9 rounded-full px-3 py-1.5 text-xs font-semibold ${queue.length ? "bg-amber-500 text-white" : "border border-neutral-300 text-neutral-700"}`}>
          مراجعة الكتابات{queue.length ? ` · ${queue.length}` : ""}
        </Link>
      </div>
      <p className="mt-1 text-xs text-neutral-500">جدول عملي بدون خريطة. اضغط على أي جهة أو مدينة لترى زبائنها وطلبياتها.</p>

      <GeoFilterForm action="/admin/geography" params={params} categories={categories} cities={cities} />
      <DefinitionsNote />

      <div className="mt-3 rounded-xl border border-neutral-200 bg-white p-3 text-sm">
        <p>
          <b>المجموع:</b> {mad0(t.salesCents)} مبيعات · {mad0(t.grossProfitCents)} ربح خام · {t.delivered} مسلّمة من {t.orders} طلبية ·
          {" "}{t.customers} زبون ({t.newCustomers} جديد، {t.repeatCustomers} متكرر، {t.loyalCustomers} دائم)
        </p>
        {queue.length > 0 && (
          <p className="mt-1 text-xs text-amber-800">
            {queue.length} كتابة مدينة غامضة أو مجهولة محسوبة في «غير محدّد» —{" "}
            <Link href="/admin/geography/review" className="underline">راجعها</Link>.
          </p>
        )}
      </div>

      {/* الهاتف */}
      <div className="mt-3 flex flex-col gap-2 md:hidden">
        {report.regions.map((r) => (
          <details key={r.code} className="rounded-xl border border-neutral-200 bg-neutral-50">
            <summary className="cursor-pointer list-none p-1"><GeoCard row={r} href={detail(r)} /></summary>
            <div className="flex flex-col gap-2 p-2">
              {r.children.map((c) => <GeoCard key={c.code} row={c} href={detail(c)} />)}
            </div>
          </details>
        ))}
      </div>

      {/* الكمبيوتر */}
      <div className="mt-3 hidden overflow-x-auto rounded-xl border border-neutral-200 bg-white md:block">
        <table className="w-full whitespace-nowrap text-sm">
          <thead className="bg-neutral-50 text-[11px] text-neutral-600">
            <tr>
              <th className="sticky right-0 bg-neutral-50 p-2 text-right">الجهة / المدينة</th>
              {METRIC_HEADERS.map((h) => <th key={h} className="p-2 text-center">{h}</th>)}
              <th className="p-2 text-right">أكثر قسم</th>
            </tr>
          </thead>
          {report.regions.map((r) => (
            <tbody key={r.code} className="border-t-2 border-neutral-200">
              <tr className="bg-brand-turquoise-tint/40 font-semibold">
                <td className="sticky right-0 bg-brand-turquoise-tint p-2">
                  <Link href={detail(r)} className="text-brand-turquoise-dark hover:underline">{r.name}</Link>
                </td>
                <MetricCells m={r.metrics} />
                <td className="p-2 text-xs">{r.topCategories[0]?.name ?? "—"}</td>
              </tr>
              {r.children.map((c) => (
                <tr key={c.code} className="hover:bg-neutral-50">
                  <td className="sticky right-0 bg-white p-2 pr-5">
                    <Link href={detail(c)} className="text-neutral-800 hover:underline">{c.name}</Link>
                    {c.children.length > 1 && <span className="mr-1 text-[10px] text-neutral-500">({c.children.length} أماكن)</span>}
                  </td>
                  <MetricCells m={c.metrics} />
                  <td className="p-2 text-xs text-neutral-600">{c.topCategories[0]?.name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>

      {byLoyal.length > 0 && (
        <>
          <h2 className="mt-6 border-r-4 border-brand-orange pr-3 text-base font-bold text-neutral-800">أين زبائننا الدائمون والمتكررون</h2>
          <ol className="mt-2 grid gap-2 sm:grid-cols-2">
            {byLoyal.map((c, i) => (
              <li key={c.code}>
                <Link href={detail(c)} className="flex items-center justify-between rounded-lg border border-neutral-200 bg-white p-2 text-sm">
                  <span>{i + 1}. {c.name}</span>
                  <span className="text-xs text-neutral-600">{c.metrics.loyalCustomers} دائم · {c.metrics.repeatCustomers} متكرر · {mad0(c.metrics.grossProfitCents)} ربح</span>
                </Link>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
