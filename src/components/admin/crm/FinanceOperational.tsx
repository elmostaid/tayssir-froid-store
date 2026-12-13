import Link from "@/components/Link";
import type { GoalProgress, MonthOperational } from "@/lib/finance/operational";
import { expenseCategoryLabel } from "@/lib/expenses/expenseCategories";
import { formatMad } from "@/lib/format";
import { MonthCloseButton } from "@/components/admin/crm/MonthCloseButton";

const mad = (cents: number) => formatMad(cents / 100);
const MONTHS_AR = ["يناير", "فبراير", "مارس", "أبريل", "ماي", "يونيو", "يوليوز", "غشت", "شتنبر", "أكتوبر", "نونبر", "دجنبر"];
export const monthLabel = (key: string) => `${MONTHS_AR[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;

function Line({ label, cents, minus, strong, note }: { label: string; cents: number; minus?: boolean; strong?: boolean; note?: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1.5 ${strong ? "border-t border-neutral-200 pt-2 font-bold" : ""}`}>
      <dt className="text-sm text-neutral-700">
        {label}
        {note && <span className="block text-[11px] font-normal text-neutral-500">{note}</span>}
      </dt>
      <dd className={`text-sm tabular-nums ${cents < 0 || (minus && cents > 0) ? "text-red-700" : ""}`}>
        {minus && cents > 0 ? `− ${mad(cents)}` : mad(cents)}
      </dd>
    </div>
  );
}

/** بطاقة الشهر التشغيلية: خام ← توصيل ← رجعات ← مصاريف ← بعد المصاريف. */
/** حالة الشهر بكلمة: نهائي / مقفل ببيانات ناقصة / مفتوح. */
export function monthStatusLabel(m: MonthOperational): { text: string; tone: "ok" | "warn" } {
  if (m.final) return { text: "✔ نهائي", tone: "ok" };
  if (m.closed) return { text: "مقفل ببيانات ناقصة", tone: "warn" };
  return { text: "مفتوح", tone: "warn" };
}

export function OperationalMonthCard({ m, isCurrent }: { m: MonthOperational; isCurrent: boolean }) {
  const label = m.final
    ? "الربح الصافي النهائي للشهر"
    : m.closed
      ? "مقفل لكن ليس نهائياً — الربح بعد المصاريف المسجلة"
      : "الربح بعد المصاريف المسجلة — ليس صافياً نهائياً";
  return (
    <section className="mt-4 rounded-xl border-2 border-brand-turquoise/40 bg-white p-4">
      <h2 className="text-base font-bold text-neutral-800">الصورة التشغيلية — {monthLabel(m.month)}</h2>
      <p className="mt-1 text-xs leading-relaxed text-neutral-500">
        كل طلبية «مسلّمة» بتاريخ الطلبية، حتى قبل وصول فاتورة التوصيل — نفس أرقام التقارير. أقرب لليومي وأقل يقيناً من «الربح المؤكد بالفواتير» أسفله.
      </p>
      <dl className="mt-3">
        <Line label={`المبيعات المحققة (${m.deliveredOrders} مسلّمة)`} cents={m.salesCents} />
        <Line
          label="الربح الخام"
          cents={m.grossProfitCents}
          strong
          note={m.approximateOrders ? `${m.approximateOrders} طلبية بثمن شراء تقديري (ثمن اليوم)` : "المبيعات − ثمن الشراء المحفوظ وقت الطلب"}
        />
        <Line
          label="صافي التوصيل (المعروف)"
          cents={m.deliveryNetCents}
          note={`${m.deliveryKnownOrders} طلبية بتكلفة معروفة${m.deliveryUnknownOrders ? ` · ${m.deliveryUnknownOrders} بلا تكلفة مسجّلة (غير محسوبة)` : ""} · يُحسب مرة واحدة من الطلبية`}
        />
        <Line
          label={`خسائر الرجعات (${m.returnedOrders})`}
          cents={m.returnLossCents}
          minus
          note={m.returnUnknownOrders ? `${m.returnUnknownOrders} رجعة بلا تكلفة مسجّلة (غير محسوبة)` : undefined}
        />
        <Line label="المصاريف المسجلة" cents={m.expensesCents} minus />
      </dl>
      <div className={`mt-3 rounded-xl p-3 text-center ${m.afterExpensesCents < 0 ? "bg-red-50 text-red-800" : m.final ? "bg-green-50 text-green-900" : "border border-amber-300 bg-amber-50 text-amber-900"}`}>
        <p className="text-xs">{label}</p>
        <p className="text-2xl font-bold tabular-nums">{mad(m.afterExpensesCents)}</p>
        {m.shippedOrders > 0 && (
          <p className="mt-1 text-[11px]">+ {m.shippedOrders} مرسلة غير مسوّاة ({mad(m.shippedSalesCents)} مبيعات) — غير محسوبة</p>
        )}
      </div>
      {!m.final && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="font-semibold">
            {m.closed ? "الشهر مقفل لكن الرقم ليس نهائياً بعد:" : "المصاريف غير مكتملة لهذا الشهر:"}
          </p>
          <ul className="mt-0.5 list-disc pe-4 ps-4">
            {m.finalityGaps.map((g) => <li key={g}>{g}</li>)}
          </ul>
          {!m.closed && m.missingCoreCategories.length > 0 && (
            <p className="mt-1">بلا أي مصروف مسجّل في: {m.missingCoreCategories.map(expenseCategoryLabel).join("، ")}.</p>
          )}
          {m.estimatedMissingDeliveryCostCents !== null && (
            <p className="mt-1">
              تقدير تكلفة التوصيل الناقصة ≈ <b className="tabular-nums">− {mad(m.estimatedMissingDeliveryCostCents)}</b> (بمتوسط
              تكاليف الشهر المعروفة) — للتنبيه فقط، غير مخصوم من الرقم أعلاه.
            </p>
          )}
          <p className="mt-1">
            سجّل المصاريف من <Link href="/admin/expenses" className="font-semibold underline">المصاريف</Link>، وتكاليف التوصيل من التسويات أو الطلبية.
            {isCurrent && " الشهر ما زال جارياً."}
          </p>
        </div>
      )}
      <p className="mt-2 text-[11px] text-neutral-500">
        لا تسجّل فواتير شركات التوصيل كمصروف: تكلفة التوصيل تُحسب تلقائياً من الفواتير والطلبيات، وتسجيلها مرة ثانية يكرّرها.
        ولا تسجّل شراء السلعة: ثمنها محسوب في الربح الخام.
      </p>
      {Object.keys(m.expensesByCategory).length > 0 && (
        <details className="mt-2 text-xs text-neutral-600">
          <summary className="cursor-pointer font-semibold">تفصيل المصاريف</summary>
          <ul className="mt-1 space-y-0.5">
            {Object.entries(m.expensesByCategory).sort((a, b) => b[1] - a[1]).map(([c, v]) => (
              <li key={c} className="flex justify-between"><span>{expenseCategoryLabel(c)}</span><span className="tabular-nums">{mad(v)}</span></li>
            ))}
          </ul>
        </details>
      )}
      <div className="mt-3"><MonthCloseButton month={m.month} closed={m.closed} missing={m.missingCoreCategories} /></div>
    </section>
  );
}

export function OperationalMonthsTable({ months }: { months: MonthOperational[] }) {
  return (
    <section className="mt-4 rounded-xl border border-neutral-200 bg-white p-4">
      <h2 className="text-base font-bold text-neutral-800">الصورة التشغيلية شهراً بشهر</h2>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full whitespace-nowrap text-xs">
          <thead className="text-neutral-500">
            <tr>
              <th className="p-1 text-right">الشهر</th>
              <th className="p-1 text-left">مبيعات</th>
              <th className="p-1 text-left">ربح خام</th>
              <th className="p-1 text-left">توصيل</th>
              <th className="p-1 text-left">رجعات</th>
              <th className="p-1 text-left">مصاريف</th>
              <th className="p-1 text-left">بعد المصاريف</th>
              <th className="p-1 text-center">الحالة</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {months.map((m) => (
              <tr key={m.month}>
                <td className="p-1"><Link href={`/admin/finance?m=${m.month}`} className="underline">{monthLabel(m.month)}</Link></td>
                <td className="p-1 text-left tabular-nums">{mad(m.salesCents)}</td>
                <td className="p-1 text-left tabular-nums">{mad(m.grossProfitCents)}</td>
                <td className="p-1 text-left tabular-nums">{mad(m.deliveryNetCents)}</td>
                <td className="p-1 text-left tabular-nums">{m.returnLossCents ? `− ${mad(m.returnLossCents)}` : "—"}</td>
                <td className="p-1 text-left tabular-nums">{m.expensesCents ? `− ${mad(m.expensesCents)}` : "0"}</td>
                <td className={`p-1 text-left font-bold tabular-nums ${m.afterExpensesCents < 0 ? "text-red-700" : ""}`}>{mad(m.afterExpensesCents)}</td>
                <td className="p-1 text-center">
                  {(() => {
                    const st = monthStatusLabel(m);
                    return <span className={st.tone === "ok" ? "text-green-800" : "text-amber-700"}>{st.text}</span>;
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function GoalTracker({ p }: { p: GoalProgress }) {
  const share = p.goalCents ? Math.min(p.achievedCents / p.goalCents, 1) : 0;
  return (
    <section className="mt-4 rounded-xl border-2 border-brand-orange/50 bg-white p-4">
      <h2 className="text-base font-bold text-neutral-800">هدف {p.year}: {mad(p.goalCents)} ربحاً صافياً</h2>
      <p className="mt-1 text-[11px] leading-relaxed text-neutral-500">
        الربح الصافي السنوي للشركة بعد كل المصاريف، قبل توزيعه بين الشريكين — لا المبيعات ولا الربح الخام.
      </p>
      {!p.started ? (
        <p className="mt-1 text-xs text-neutral-600">يبدأ العدّ في 1 يناير {p.year}. المطلوب: {mad(Math.ceil(p.goalCents / 12))} صافية كل شهر.</p>
      ) : (
        <>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-neutral-100" role="img" aria-label={`${Math.round(share * 100)}%`}>
            <div className="h-full bg-brand-orange" style={{ width: `${share * 100}%` }} />
          </div>
          <p className="mt-2 text-sm">
            المحقق: <b className="tabular-nums">{mad(p.achievedCents)}</b> ({Math.round(share * 100)}%) · المتبقي {mad(p.remainingCents)} على {p.remainingMonths} شهر
          </p>
          {!p.allFinal && (
            <p className="mt-1 text-xs text-amber-800">
              رقم «بعد المصاريف المسجلة» — ليس صافياً نهائياً: {p.finalMonths} من {p.months.length} شهر نهائي. الشهر يصير
              نهائياً حين تُقفل مصاريفه ولا تبقى فيه تكلفة توصيل مجهولة ولا طلبية مفتوحة.
            </p>
          )}
        </>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-2 text-center text-xs">
        <div className="rounded-lg bg-neutral-50 p-2">
          <dt className="text-neutral-500">المطلوب شهرياً</dt>
          <dd className="mt-0.5 text-sm font-bold tabular-nums">{mad(p.requiredPerMonthCents)}</dd>
        </div>
        <div className="rounded-lg bg-neutral-50 p-2">
          <dt className="text-neutral-500">الوتيرة الحالية (آخر {p.recentPaceMonths.length} شهور)</dt>
          <dd className={`mt-0.5 text-sm font-bold tabular-nums ${p.recentPacePerMonthCents !== null && p.recentPacePerMonthCents < p.requiredPerMonthCents ? "text-red-700" : "text-green-800"}`}>
            {p.recentPacePerMonthCents === null ? "—" : mad(p.recentPacePerMonthCents)}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-[11px] text-neutral-500">
        الوتيرة = متوسط «بعد المصاريف المسجلة» لـ{p.recentPaceMonths.map(monthLabel).join("، ") || "—"}. ما دامت المصاريف ناقصة فهي أعلى من الحقيقة.
      </p>
    </section>
  );
}
