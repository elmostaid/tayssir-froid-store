import Link from "@/components/Link";
import { GEO_PRESET_LABELS, type GeoParams } from "@/lib/geo/geoParams";
import { REGIONS, REGION_ORDER } from "@/lib/geo/places";
import type { GeoMetrics, GeoRow } from "@/lib/geo/geoReport";
import { mad0, pct } from "@/components/admin/crm/CrmBits";

const field = "min-h-11 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm";

export function GeoFilterForm({
  action,
  params,
  categories,
  cities,
}: {
  action: string;
  params: GeoParams;
  categories: { id: number; name: string }[];
  cities: { code: string; name: string }[];
}) {
  const active =
    params.preset !== "all" || Boolean(params.region) || Boolean(params.city) || params.categoryId !== null;
  const summary = [
    GEO_PRESET_LABELS[params.preset],
    params.region ? (REGIONS as Record<string, string>)[params.region] ?? "غير محدّد" : null,
    params.city ? cities.find((c) => c.code === params.city)?.name ?? null : null,
    params.categoryId ? categories.find((c) => c.id === params.categoryId)?.name ?? null : null,
  ].filter(Boolean).join(" · ");
  return (
    <details open={active} className="mt-3 rounded-xl border border-neutral-200 bg-white p-2">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-1 text-sm font-semibold text-neutral-700">
        <span>الفترة والفلاتر</span>
        <span className="truncate text-xs font-normal text-neutral-500">{summary}</span>
      </summary>
    <form action={action} method="GET" className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-6">
      <select name="p" defaultValue={params.preset} className={field} aria-label="الفترة">
        {Object.entries(GEO_PRESET_LABELS).map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
      <input type="date" name="from" defaultValue={params.preset === "custom" ? params.range.from ?? "" : ""} className={field} aria-label="من" />
      <input type="date" name="to" defaultValue={params.preset === "custom" ? params.range.to ?? "" : ""} className={field} aria-label="إلى" />
      <select name="region" defaultValue={params.region} className={field} aria-label="الجهة">
        <option value="">كل الجهات</option>
        {REGION_ORDER.map((r) => (
          <option key={r} value={r}>{REGIONS[r]}</option>
        ))}
        <option value="unknown">غير محدّد</option>
      </select>
      <select name="city" defaultValue={params.city} className={field} aria-label="المدينة">
        <option value="">كل المدن</option>
        {cities.map((c) => (
          <option key={c.code} value={c.code}>{c.name}</option>
        ))}
      </select>
      <select name="cat" defaultValue={params.categoryId ?? ""} className={field} aria-label="القسم">
        <option value="">كل الأقسام</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </select>
      <button type="submit" className="col-span-2 min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white lg:col-span-1">
        تطبيق
      </button>
      <p className="col-span-2 self-center text-[11px] text-neutral-500 lg:col-span-5">
        «فترة محددة» تستعمل التاريخين؛ باقي الفترات تتجاهلهما. فلتر القسم يحصر المبيعات والربح في منتجات ذلك القسم.
      </p>
    </form>
    </details>
  );
}

export function MetricCells({ m }: { m: GeoMetrics }) {
  const delivery = m.deliveryKnownOrders
    ? `${mad0(m.deliveryCostCents)} / ${mad0(m.deliveryFeeOnKnownCents)}`
    : "—";
  return (
    <>
      <td className="p-2 text-center tabular-nums">{m.customers}</td>
      <td className="p-2 text-center tabular-nums">{m.newCustomers}</td>
      <td className="p-2 text-center tabular-nums">{m.repeatCustomers}</td>
      <td className="p-2 text-center tabular-nums">{m.loyalCustomers}</td>
      <td className="p-2 text-center tabular-nums">{m.orders}</td>
      <td className="p-2 text-center tabular-nums">{m.delivered}</td>
      <td className="p-2 text-center tabular-nums">{m.cancelled}</td>
      <td className="p-2 text-center tabular-nums">{m.returned}</td>
      <td className="p-2 text-center tabular-nums">{m.open}</td>
      <td className="p-2 text-left tabular-nums font-semibold text-brand-orange">{mad0(m.salesCents)}</td>
      <td className="p-2 text-left tabular-nums">{mad0(m.grossProfitCents)}</td>
      <td className="p-2 text-left tabular-nums">{mad0(m.aovCents)}</td>
      <td className="p-2 text-center tabular-nums">{pct(m.successRate)}</td>
      <td className="p-2 text-left text-xs tabular-nums" title={`${m.deliveryKnownOrders} طلبية بتكلفة معروفة`}>
        {delivery}
        {m.deliveryKnownOrders > 0 && <span className="block text-[10px] text-neutral-500">{m.deliveryKnownOrders}/{m.delivered} معروفة</span>}
      </td>
      <td className="p-2 text-left text-xs tabular-nums">{m.returnLossCents ? mad0(m.returnLossCents) : "—"}</td>
    </>
  );
}

export const METRIC_HEADERS = [
  "زبائن", "جدد", "متكررون", "دائمون", "طلبيات", "مسلّمة", "ملغاة", "مرتجعة", "مفتوحة",
  "مبيعات", "ربح خام", "متوسط", "نجاح التسليم", "توصيل: تكلفة / محصّل", "خسارة مرتجعات",
];

export function GeoCard({ row, href }: { row: GeoRow; href: string }) {
  const m = row.metrics;
  return (
    <Link href={href} className="block rounded-xl border border-neutral-200 bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="font-bold text-neutral-800">{row.name}</p>
        <p className="text-sm font-bold tabular-nums text-brand-orange">{mad0(m.salesCents)}</p>
      </div>
      <p className="mt-1 text-xs text-neutral-600">
        ربح {mad0(m.grossProfitCents)} · {m.customers} زبون ({m.repeatCustomers} متكرر، {m.loyalCustomers} دائم، {m.newCustomers} جديد)
      </p>
      <p className="text-xs text-neutral-600">
        {m.delivered} مسلّمة · {m.cancelled} ملغاة · {m.returned} مرتجعة · {m.open} مفتوحة · نجاح {pct(m.successRate)} · متوسط {mad0(m.aovCents)}
      </p>
      {row.topCategories[0] && <p className="mt-1 text-[11px] text-neutral-500">الأول: {row.topCategories[0].name}</p>}
    </Link>
  );
}

export function DefinitionsNote() {
  return (
    <details className="mt-3 rounded-xl border border-neutral-200 bg-white p-3 text-xs leading-relaxed text-neutral-700">
      <summary className="cursor-pointer font-semibold">طريقة الحساب</summary>
      <ul className="mt-2 list-disc space-y-1 pr-4">
        <li><b>المبيعات والربح الخام</b>: الطلبيات المسلّمة في الفترة فقط (الربح = المبيعات − ثمن الشراء المحفوظ وقت الطلب). المرسلة غير المسوّاة ضمن «مفتوحة».</li>
        <li><b>نجاح التسليم</b> = مسلّمة ÷ (مسلّمة + مرتجعة). الإلغاء قبل الإرسال لا يدخل فيه لأن أغلبه قرارنا.</li>
        <li><b>الزبائن</b>: أرقام مختلفة طلبت في الفترة. <b>جدد</b>: أول تسليم لهم في الفترة. <b>متكررون</b>: لهم زيارتا شراء أو أكثر. <b>دائمون</b>: حسب معايير التصنيف.</li>
        <li><b>التوصيل</b>: التكلفة المعروفة فقط (فاتورة الناقل، وإلا المدخلة يدوياً) مقابل ما دفعه الزبون عن نفس الطلبيات. ما لا رقم له لا يُقدَّر.</li>
        <li><b>المكان</b> يُقرأ من كتابة المدينة للتحليل فقط؛ العنوان الأصلي لا يتغير. الكتابات الغامضة تبقى «غير محدّد» حتى تراجعها.</li>
        <li>الطلبيات المؤرشفة محسوبة حسب حالتها.</li>
      </ul>
    </details>
  );
}
