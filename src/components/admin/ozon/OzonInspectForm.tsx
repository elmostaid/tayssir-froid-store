"use client";

import { useActionState } from "react";
import { inspectOzonParcelAction, type InspectState } from "@/app/admin/(protected)/tools/ozon/actions";
import { OZON_STATUS_CLASSES, OZON_STATUS_LABELS } from "@/lib/ozon/status";

const initial: InspectState = { error: null, result: null, at: null };
const dh = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("fr-MA", { minimumFractionDigits: 2 })} درهم`);

export function OzonInspectForm() {
  const [state, action, pending] = useActionState(inspectOzonParcelAction, initial);
  const r = state.result;
  return (
    <div className="mt-4 flex flex-col gap-3">
      <form action={action} className="flex flex-col gap-2 rounded-xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-end">
        <label className="flex-1 text-sm">
          <span className="mb-1 block font-semibold text-neutral-700">رقم التتبع</span>
          <input
            name="trackingNumber"
            required
            dir="ltr"
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="مثلاً KS2846416…"
            className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 font-mono text-sm uppercase"
          />
        </label>
        <button type="submit" disabled={pending} className="min-h-11 rounded-full bg-neutral-900 px-5 text-sm font-semibold text-white disabled:opacity-50">
          {pending ? "جارٍ الفحص…" : "فحص (قراءة فقط)"}
        </button>
      </form>

      {state.error && (
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-2 text-sm font-semibold text-red-700">
          {state.error}
        </p>
      )}

      {r && (
        <section className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4" data-inspect-found={r.found}>
          <p className="text-sm font-semibold text-neutral-800">
            <span dir="ltr" className="font-mono">{r.trackingNumber}</span> —{" "}
            {r.found === "yes" ? "موجود عند OzonExpress ✓" : r.found === "no" ? "غير موجود عند OzonExpress" : "لا جواب واضح (أعد المحاولة)"}
          </p>
          {r.tracking && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-neutral-500">آخر حالة:</span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${OZON_STATUS_CLASSES[r.tracking.category]}`}>
                {OZON_STATUS_LABELS[r.tracking.category]}
              </span>
              <span dir="ltr" className="text-neutral-700">«{r.tracking.statusRaw}»</span>
              {r.tracking.at && <span dir="ltr" className="text-xs text-neutral-500">{r.tracking.at}</span>}
            </p>
          )}
          {r.info && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-neutral-500">المدينة</dt>
              <dd><bdi>{r.info.cityName ?? "—"}</bdi>{r.info.cityId !== null && <span className="text-xs text-neutral-500"> (#{r.info.cityId})</span>}</dd>
              <dt className="text-neutral-500">مبلغ التحصيل</dt>
              <dd>{dh(r.info.price)}</dd>
              <dt className="text-neutral-500">تعريفة التسليم</dt>
              <dd>{dh(r.info.deliveredPrice)} <span className="text-xs text-neutral-500">(أساسية — الفاتورة هي المرجع)</span></dd>
              <dt className="text-neutral-500">تعريفة الرفض / الرجوع</dt>
              <dd>{dh(r.info.refusedPrice)} / {dh(r.info.returnedPrice)}</dd>
            </dl>
          )}
          <details className="text-xs text-neutral-600">
            <summary className="cursor-pointer font-semibold">شكل الجواب الخام (بيانات الزبون مقنَّعة)</summary>
            {(["parcelInfoCall", "trackingCall"] as const).map((k) => (
              <div key={k} className="mt-2">
                <p className="font-semibold" dir="ltr">
                  {k === "parcelInfoCall" ? "parcel-info" : "tracking"} · HTTP {r[k].httpStatus ?? "—"} · {r[k].ms} ms
                  {r[k].note ? ` · ${r[k].note}` : ""}
                </p>
                <pre dir="ltr" className="mt-1 max-h-72 overflow-auto rounded-lg bg-neutral-50 p-2 text-[11px] leading-snug" data-shape={k}>
                  {JSON.stringify(r[k].shape, null, 2)}
                </pre>
              </div>
            ))}
          </details>
        </section>
      )}
    </div>
  );
}
