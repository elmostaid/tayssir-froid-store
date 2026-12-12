import { redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { buildReviewQueue, MATCH_LABELS, needsReview, type ReviewItem } from "@/lib/geo/geoReport";
import { allPlaces, REGION_ORDER, REGIONS, type Place } from "@/lib/geo/places";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { PlaceDecisionForm } from "@/components/admin/crm/PlaceDecisionForm";
import { mad0 } from "@/components/admin/crm/CrmBits";

export const dynamic = "force-dynamic";
export const metadata = { title: "مراجعة كتابات المدن" };

const label = (p: Place) => (p.localityName ? `${p.localityName} — ${p.cityName}` : p.cityName);

type Search = Record<string, string | string[] | undefined>;

export default async function GeoReviewPage({ searchParams }: { searchParams: Promise<Search> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");
  const sp = await searchParams;
  const tab = (Array.isArray(sp.tab) ? sp.tab[0] : sp.tab) ?? "todo";

  const data = await loadSection(loadCrmBase, "geography-review");
  if (!data.ok) return <SectionUnavailable label="مراجعة المدن" />;
  const all = buildReviewQueue(data.value.orders, data.value.aliases);
  const todo = all.filter(needsReview);
  const partial = all.filter((i) => !i.decided && i.match === "partial");
  const decided = all.filter((i) => i.decided);
  const list: ReviewItem[] = tab === "partial" ? partial : tab === "decided" ? decided : todo;

  const places = allPlaces();
  const groups = REGION_ORDER.map((r) => ({
    region: REGIONS[r],
    options: places.filter((p) => p.regionCode === r).map((p) => ({ code: p.code, label: label(p) })),
  }));
  const chip = (active: boolean) =>
    `inline-flex min-h-9 items-center rounded-full border px-3 text-xs font-semibold ${active ? "border-brand-turquoise bg-brand-turquoise text-white" : "border-neutral-300 bg-white text-neutral-700"}`;

  return (
    <div className="mx-auto max-w-3xl pb-16">
      <Link href="/admin/geography" className="text-xs font-semibold text-brand-turquoise-dark">→ المناطق</Link>
      <h1 className="mt-1 text-xl font-bold text-neutral-800">مراجعة كتابات المدن</h1>
      <p className="mt-1 text-xs leading-relaxed text-neutral-500">
        القرار هنا يحدّد كيف تُقرأ الكتابة في التحليل فقط — <b>عنوان الطلبية الأصلي لا يتغير أبداً</b>.
        الكتابات الغامضة لا تُنسب تلقائياً لأي مدينة حتى تقرّر أنت. {all.length} كتابة مختلفة في كل الطلبيات.
        بعد الحفظ تخرج الكتابة من هذه القائمة فوراً، وتجدها في «قرارات سابقة» حيث يمكن تغيير القرار أو إلغاؤه.
      </p>
      <nav className="mt-3 flex flex-wrap gap-2">
        <Link href="/admin/geography/review" className={chip(tab === "todo")}>تحتاج قراراً · {todo.length}</Link>
        <Link href="/admin/geography/review?tab=partial" className={chip(tab === "partial")}>مطابقة جزئية (للتأكد) · {partial.length}</Link>
        <Link href="/admin/geography/review?tab=decided" className={chip(tab === "decided")}>قرارات سابقة · {decided.length}</Link>
      </nav>

      <ul className="mt-3 flex flex-col gap-2">
        {list.map((item) => (
          <li key={item.rawKey} className="rounded-xl border border-neutral-200 bg-white p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-bold text-neutral-800">«{item.sample || "(فارغ)"}»</p>
                <p className="text-xs text-neutral-500">
                  {MATCH_LABELS[item.match]}
                  {item.decided && " · تمت مراجعتها"}
                  {item.place && ` · تُقرأ الآن: ${label(item.place)} (${item.place.regionName})`}
                  {!item.place && item.decided && " · غير محدّدة"}
                </p>
                {item.candidates.length > 1 && (
                  <p className="text-xs text-amber-800">تطابق: {item.candidates.map(label).join(" / ")}</p>
                )}
              </div>
              <p className="text-left text-xs text-neutral-600">
                {item.orders} طلبية · {item.delivered} مسلّمة · {mad0(item.salesCents)}
                <br />
                <Link href={`/admin/orders/${item.lastOrderId}`} className="underline">آخر طلبية بهذه الكتابة</Link>
              </p>
            </div>
            <div className="mt-2">
              <PlaceDecisionForm
                raw={item.sample}
                decided={item.decided}
                suggestions={(item.candidates.length ? item.candidates : item.place ? [item.place] : []).map((p) => ({ code: p.code, label: label(p) }))}
                groups={groups}
              />
            </div>
          </li>
        ))}
        {list.length === 0 && <li className="text-sm text-neutral-500">لا شيء هنا.</li>}
      </ul>
    </div>
  );
}
