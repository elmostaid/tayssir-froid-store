import { notFound, redirect } from "next/navigation";
import Link from "@/components/Link";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { loadSection } from "@/lib/admin/sectionData";
import { loadCrmBase } from "@/lib/crm/view";
import { customerToken } from "@/lib/crm/customerToken";
import { buildGeoReport, findGeoRow, MATCH_LABELS, UNKNOWN_CODE, type GeoRow } from "@/lib/geo/geoReport";
import { CITIES, placeByCode, REGIONS } from "@/lib/geo/places";
import { geoQuery, parseGeoParams } from "@/lib/geo/geoParams";
import { ORDER_STATUS_BADGE_CLASSES, ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/orderStatus";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { DefinitionsNote, GeoFilterForm } from "@/components/admin/crm/GeoParts";
import { SegmentBadge, SectionTitle, Stat, mad0, pct, shortDate } from "@/components/admin/crm/CrmBits";

export const dynamic = "force-dynamic";
export const metadata = { title: "تفاصيل المنطقة" };

type Search = Record<string, string | string[] | undefined>;

export default async function GeoPlacePage({ params: routeParams, searchParams }: { params: Promise<{ place: string }>; searchParams: Promise<Search> }) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const { place: slug } = await routeParams;
  const m = /^(region|city|locality)-([a-z0-9_.-]+)$/.exec(decodeURIComponent(slug));
  if (!m) notFound();
  const level = m[1] as GeoRow["level"];
  const code = m[2];
  let regionCode: string | null = null;
  let cityCode: string | null = null;
  if (level === "region") {
    if (code !== UNKNOWN_CODE && !(code in REGIONS)) notFound();
    regionCode = code;
  } else if (code === UNKNOWN_CODE) {
    regionCode = UNKNOWN_CODE;
  } else {
    const p = placeByCode(code);
    if (!p) notFound();
    regionCode = p.regionCode;
    cityCode = p.cityCode;
  }

  const raw = await searchParams;
  const sp = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const data = await loadSection(loadCrmBase, "geography-place");
  if (!data.ok) return <SectionUnavailable label="تفاصيل المنطقة" />;
  const base = data.value;
  const params = parseGeoParams(sp, base.today);
  const report = buildGeoReport({
    orders: base.orders,
    lines: base.lines,
    customersByKey: base.byKey,
    aliases: base.aliases,
    filters: { range: params.range, regionCode, cityCode, categoryId: params.categoryId },
  });
  const row = findGeoRow(report, level, code);
  const inPlace = report.orders.filter(({ place }) => {
    if (level === "region") return (place.place?.regionCode ?? UNKNOWN_CODE) === code;
    if (level === "city") return (place.place?.cityCode ?? UNKNOWN_CODE) === code;
    return (place.place ? place.place.localityCode ?? place.place.cityCode : UNKNOWN_CODE) === code;
  });

  const byCustomer = new Map<string, { orders: number; delivered: number; salesCents: number }>();
  for (const { order } of inPlace) {
    if (!order.phoneKey) continue;
    const s = byCustomer.get(order.phoneKey) ?? { orders: 0, delivered: 0, salesCents: 0 };
    s.orders += 1;
    if (order.status === "delivered") {
      s.delivered += 1;
      s.salesCents += order.itemsCents;
    }
    byCustomer.set(order.phoneKey, s);
  }
  const customers = [...byCustomer.entries()]
    .map(([key, s]) => ({ c: base.byKey.get(key)!, s }))
    .filter((x) => x.c)
    .sort((a, b) => b.s.salesCents - a.s.salesCents || b.s.orders - a.s.orders);
  const spellings = new Map<string, { sample: string; n: number; match: string; decided: boolean }>();
  for (const { order, place } of inPlace) {
    const s = spellings.get(place.rawKey) ?? { sample: order.cityRaw, n: 0, match: MATCH_LABELS[place.match], decided: place.decided };
    s.n += 1;
    spellings.set(place.rawKey, s);
  }

  const title = row?.name ?? (level === "region" && code !== UNKNOWN_CODE ? REGIONS[code as keyof typeof REGIONS] : "غير محدّد");
  const q = geoQuery(params);
  const categories = [...new Map(base.lines.filter((l) => l.categoryId).map((l) => [l.categoryId!, l.categoryName])).entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  const cities = CITIES.map((c) => ({ code: c.code, name: c.name }));
  const mt = row?.metrics;
  const recent = [...inPlace].sort((a, b) => (a.order.createdAt < b.order.createdAt ? 1 : -1)).slice(0, 100);

  return (
    <div className="mx-auto max-w-5xl pb-16">
      <Link href={`/admin/geography${q}`} className="text-xs font-semibold text-brand-turquoise-dark">→ كل المناطق</Link>
      <h1 className="mt-1 text-xl font-bold text-neutral-800">{title}</h1>
      <p className="text-xs text-neutral-500">
        {level === "region" ? "جهة" : level === "city" ? "مدينة / إقليم" : "مكان"}
        {cityCode && regionCode && regionCode !== UNKNOWN_CODE && ` · ${REGIONS[regionCode as keyof typeof REGIONS]}`}
      </p>

      <GeoFilterForm action={`/admin/geography/${level}-${code}`} params={{ ...params, region: "", city: "" }} categories={categories} cities={cities} />
      <DefinitionsNote />

      {!mt ? (
        <p className="mt-4 text-sm text-neutral-500">لا طلبيات في هذه الفترة بهذه الفلاتر.</p>
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="المبيعات المحققة" value={mad0(mt.salesCents)} tone="orange" />
            <Stat label="الربح الخام" value={mad0(mt.grossProfitCents)} note={`هامش ${pct(mt.salesCents ? mt.grossProfitCents / mt.salesCents : null)}`} />
            <Stat label="متوسط الطلبية" value={mad0(mt.aovCents)} />
            <Stat label="نجاح التسليم" value={pct(mt.successRate)} note={`إلغاء ${pct(mt.cancelRate)}`} />
            <Stat label="الزبائن" value={mt.customers} note={`${mt.newCustomers} جديد · ${mt.repeatCustomers} متكرر · ${mt.loyalCustomers} دائم`} />
            <Stat label="الطلبيات" value={mt.orders} note={`${mt.delivered} مسلّمة · ${mt.cancelled} ملغاة · ${mt.returned} مرتجعة · ${mt.open} مفتوحة`} />
            <Stat
              label="التوصيل (المعروف)"
              value={mt.deliveryKnownOrders ? `${mad0(mt.deliveryCostCents)}` : "—"}
              note={mt.deliveryKnownOrders ? `مقابل ${mad0(mt.deliveryFeeOnKnownCents)} محصّلة · ${mt.deliveryKnownOrders}/${mt.delivered} طلبية` : "لا تكلفة مسجّلة"}
            />
            <Stat label="خسارة المرتجعات" value={mt.returnLossCents ? mad0(mt.returnLossCents) : "—"} tone={mt.returnLossCents ? "amber" : undefined} />
          </dl>

          {row && row.children.length > 0 && (
            <>
              <SectionTitle>{level === "region" ? "المدن" : "الأماكن"}</SectionTitle>
              <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
                {row.children.map((ch) => (
                  <li key={ch.code}>
                    <Link href={`/admin/geography/${ch.level}-${ch.code}${q}`} className="flex items-center justify-between gap-2 p-2 text-sm hover:bg-neutral-50">
                      <span>{ch.name}</span>
                      <span className="text-xs text-neutral-600">
                        {mad0(ch.metrics.salesCents)} · {ch.metrics.customers} زبون · {ch.metrics.repeatCustomers} متكرر · نجاح {pct(ch.metrics.successRate)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <SectionTitle>أكثر الأقسام مبيعاً</SectionTitle>
              <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white text-sm">
                {row!.topCategories.map((c) => (
                  <li key={c.name} className="flex justify-between p-2"><span>{c.name}</span><span className="tabular-nums">{mad0(c.salesCents)}</span></li>
                ))}
                {row!.topCategories.length === 0 && <li className="p-2 text-xs text-neutral-500">لا مبيعات مسلّمة.</li>}
              </ul>
            </div>
            <div>
              <SectionTitle>أكثر المنتجات مبيعاً</SectionTitle>
              <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white text-sm">
                {row!.topProducts.map((p) => (
                  <li key={`${p.productId}-${p.sku}`} className="flex justify-between gap-2 p-2">
                    <span className="min-w-0 truncate">{p.name}</span>
                    <span className="shrink-0 tabular-nums">{mad0(p.salesCents)} · {p.quantity}</span>
                  </li>
                ))}
                {row!.topProducts.length === 0 && <li className="p-2 text-xs text-neutral-500">لا مبيعات مسلّمة.</li>}
              </ul>
            </div>
          </div>

          <SectionTitle tone="orange">الزبائن ({customers.length})</SectionTitle>
          <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
            {customers.slice(0, 200).map(({ c, s }) => (
              <li key={c.key}>
                <Link href={`/admin/customers/${customerToken(c.key)}`} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm hover:bg-neutral-50">
                  <span className="min-w-0">
                    <span className="font-semibold text-neutral-800">{c.name || "بلا اسم"}</span>
                    <span className="mr-2 text-xs text-neutral-500">{c.cityRaw}</span>
                  </span>
                  <span className="flex items-center gap-2 text-xs">
                    <SegmentBadge segment={c.segment} vip={c.vip} />
                    <span className="tabular-nums">{mad0(s.salesCents)} · {s.delivered}/{s.orders}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>

          <SectionTitle>الطلبيات (آخر {recent.length})</SectionTitle>
          <ul className="mt-2 divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-white">
            {recent.map(({ order: o }) => (
              <li key={o.id}>
                <Link href={`/admin/orders/${o.id}`} className="flex items-center justify-between gap-2 p-2 text-sm hover:bg-neutral-50">
                  <span>
                    <span className="font-semibold text-brand-turquoise-dark" dir="ltr">{o.orderNumber}</span>
                    <span className="mr-2 text-xs text-neutral-500">{shortDate(o.day)} · {o.cityRaw}{o.archived ? " · مؤرشفة" : ""}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${ORDER_STATUS_BADGE_CLASSES[o.status as OrderStatus] ?? ""}`}>
                      {ORDER_STATUS_LABELS[o.status as OrderStatus] ?? o.status}
                    </span>
                    <span className="tabular-nums">{mad0(o.itemsCents)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>

          <SectionTitle>الكتابات الأصلية المحسوبة هنا</SectionTitle>
          <p className="mt-1 text-[11px] text-neutral-500">كما كُتبت في الطلبيات — لم يُعدَّل أي عنوان.</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {[...spellings.values()].sort((a, b) => b.n - a.n).map((s) => (
              <li key={s.sample} className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs">
                {s.sample || "(فارغ)"} · {s.n} <span className="text-neutral-500">({s.decided ? "مراجَعة يدوياً" : s.match})</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
