"use client";

import { useState, useTransition } from "react";
import {
  cancelOzonShipmentAction,
  continueOzonShipmentAction,
  refreshOzonTrackingAction,
  retryOzonFailedAction,
  type OzonActionState,
} from "@/app/admin/(protected)/orders/ozonActions";
import { FreshPdfLink } from "@/components/admin/FreshPdfLink";
import { formatDh } from "@/lib/ozon/codSplit";
import type { Shipment } from "@/lib/ozon/shipments";
import { OZON_STATUS_CLASSES, OZON_STATUS_LABELS } from "@/lib/ozon/status";

const STATE_LABELS = {
  pending: { text: "لم يُرسَل بعد", cls: "bg-neutral-100 text-neutral-700" },
  sending: { text: "قيد الإرسال…", cls: "bg-sky-100 text-sky-700" },
  failed: { text: "رفضته OzonExpress", cls: "bg-red-100 text-red-700" },
  unknown: { text: "بلا جواب — يُتحقَّق منه", cls: "bg-amber-100 text-amber-800" },
} as const;

export function OzonShipmentCard({
  shipment,
  orderStatus,
  actualDeliveryCostCents = null,
  owner,
  canCreate,
  deliverySummary,
}: {
  shipment: Shipment;
  orderStatus: string;
  /** orders.actual_delivery_cost — من فاتورة OzonExpress وحدها. */
  actualDeliveryCostCents?: number | null;
  owner: boolean;
  canCreate: boolean;
  deliverySummary: string;
}) {
  const [result, setResult] = useState<OzonActionState | null>(null);
  const [pending, start] = useTransition();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  const run = (fn: () => Promise<OzonActionState>) => start(async () => setResult(await fn()));
  const parcels = shipment.parcels;
  const created = parcels.filter((p) => p.requestState === "created").length;
  const complete = created === parcels.length;
  const failed = parcels.some((p) => p.requestState === "failed");
  const incomplete = !complete || !shipment.deliveryNoteSaved;
  const pickedUp = parcels.some((p) => p.ozonStatus && p.ozonStatus !== "new");
  const finished = parcels.some((p) => p.ozonStatus === "delivered" || p.ozonStatus === "refused" || p.ozonStatus === "returned");
  const delivered = parcels.filter((p) => p.ozonStatus === "delivered").length;
  const back = parcels.filter((p) => p.ozonStatus === "refused" || p.ozonStatus === "returned").length;
  const partial = delivered > 0 && delivered < created;
  const orderGone = orderStatus === "cancelled" || orderStatus === "returned";
  const notShippedYet = ["confirmed", "preparing"].includes(orderStatus);
  const labelHref = (format: string) => `/admin/orders/${shipment.orderId}/ozon-labels?format=${format}`;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-neutral-700">
        <bdi className="font-semibold">{shipment.cityName}</bdi> · {shipment.parcelCount === 1 ? "كرطونة واحدة" : `${shipment.parcelCount} كرطونات`} · تحصيل{" "}
        {formatDh(shipment.codTotalCents)}
        {shipment.codMode === "manual" && <span className="text-neutral-500"> (توزيع يدوي)</span>}
      </p>

      <p className="text-xs text-neutral-600" data-parcel-note-shown>
        Commentaire على التيكيت:{" "}
        {shipment.parcelNote ? <span className="font-semibold text-neutral-800">«{shipment.parcelNote}»</span> : <span className="text-neutral-500">فارغ</span>}
      </p>

      {orderGone && (
        <p role="alert" className="rounded-lg border-2 border-red-400 bg-red-50 p-2 text-sm font-semibold text-red-700">
          الطلبية {orderStatus === "cancelled" ? "ملغاة" : "راجعة"} ولها طرود مسجّلة عند OzonExpress: احذفها من لوحة OzonExpress، ثم «إلغاء الربط» هنا.
        </p>
      )}
      {partial && (
        <div role="alert" data-partial-delivery className="rounded-lg border-2 border-amber-500 bg-amber-50 p-2 text-sm text-amber-900">
          <p className="font-bold">
            ⚠ تسليم جزئي: {delivered} من {created} كرطونات سُلّمت
            {back > 0 && <> · {back} رجعت أو رفضها الزبون</>}.
          </p>
          <p className="mt-1 text-xs leading-relaxed">
            لا يمكن إلغاء الطلبية ولا تعليمها «راجعة»: ذلك يُرجع مخزون الطلبية كاملة، والزبون تسلّم جزءاً منها. لإرجاع
            الكرطونات الراجعة وحدها إلى المخزون حين تصلك، أنقص كمياتها من «تعديل محتوى الطلب».
          </p>
        </div>
      )}
      {!orderGone && complete && notShippedYet && !partial && (
        <p className={`rounded-lg p-2 text-sm ${pickedUp ? "bg-sky-50 text-sky-800" : "bg-amber-50 text-amber-800"}`}>
          {finished
            ? "انتهى التوصيل عند OzonExpress (انظر التتبع) — حدّث حالة الطلبية بنفسك."
            : pickedUp
              ? "استلمها OzonExpress — يمكنك الآن تغيير حالة الطلبية إلى «تم الإرسال»."
              : "الطرود مسجّلة عند OzonExpress، والطلبية لم تُعتبر مُرسلة بعد: غيّر الحالة إلى «تم الإرسال» حين يستلمها الموزّع."}
        </p>
      )}

      <ul className="flex flex-col divide-y divide-neutral-100 rounded-lg border border-neutral-200">
        {parcels.map((p) => {
          const badge =
            p.requestState === "created"
              ? { text: OZON_STATUS_LABELS[p.ozonStatus ?? "new"], cls: OZON_STATUS_CLASSES[p.ozonStatus ?? "new"] }
              : STATE_LABELS[p.requestState];
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-parcel-state={p.requestState}>
              <span className="tabular-nums text-neutral-800">
                {p.seq}/{shipment.parcelCount} · <span className="font-semibold">{formatDh(p.codCents)}</span>
              </span>
              <span className="font-mono text-xs text-neutral-600" dir="ltr">{p.trackingNumber}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`} title={p.ozonStatusRaw ?? undefined}>
                {badge.text}
              </span>
              {p.lastError && p.requestState !== "created" && <span className="w-full text-xs text-red-700">{p.lastError}</span>}
            </li>
          );
        })}
      </ul>

      {created > 0 && <p className="text-xs text-neutral-600">التتبع: {deliverySummary}</p>}
      {owner && (
        <p className="text-xs text-neutral-600" data-actual-cost={actualDeliveryCostCents === null ? "pending" : "recorded"}>
          تكلفة التوصيل الفعلية:{" "}
          {actualDeliveryCostCents === null ? (
            <span className="font-semibold text-amber-700">غير مسجَّلة بعد</span>
          ) : (
            <span className="font-semibold text-neutral-800">{formatDh(actualDeliveryCostCents)}</span>
          )}{" "}
          — تُحسب من فاتورة OzonExpress بجمع رسوم كل كرطونة (مع الوزن الزائد). التعريفة التقديرية لا تدخل الأرباح.
        </p>
      )}

      {result && (
        <p role={result.error ? "alert" : "status"} className={`text-sm ${result.error ? "font-semibold text-red-700" : "text-green-700"}`}>
          {result.error ?? result.message}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {shipment.deliveryNoteSaved && (
          <>
            {/* الرئيسي: ملف واحد للتحميل، صفحة 100×100 مم حقيقية لكل كرطونة (التيكيت الرسمي بهامش 2 مم). */}
            <FreshPdfLink
              href={labelHref("pdf100")}
              className="flex min-h-12 w-full items-center justify-center rounded-full bg-neutral-900 px-5 py-3 text-sm font-bold text-white"
            >
              ⬇️ تحميل التيكيتات PDF 100×100
            </FreshPdfLink>
            <FreshPdfLink href={labelHref("10x10")} className="min-h-10 rounded-full border border-neutral-300 px-4 py-2 text-xs font-semibold text-neutral-700">
              الملف الرسمي الأصلي
            </FreshPdfLink>
            <FreshPdfLink href={labelHref("standard")} className="min-h-10 rounded-full border border-neutral-300 px-4 py-2 text-xs font-semibold text-neutral-700">
              بون التوصيل
            </FreshPdfLink>
            <FreshPdfLink href={labelHref("a4")} className="min-h-10 rounded-full border border-neutral-200 px-4 py-2 text-xs text-neutral-500">
              تيكيتات A4 (احتياط)
            </FreshPdfLink>
          </>
        )}
        {created > 0 && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => refreshOzonTrackingAction(shipment.orderId, shipment.id))}
            className="min-h-10 rounded-full border border-neutral-300 px-4 text-xs font-semibold text-neutral-700 disabled:opacity-50"
          >
            {pending ? "…" : "تحديث التتبع"}
          </button>
        )}
        {owner && canCreate && incomplete && !failed && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => continueOzonShipmentAction(shipment.orderId, shipment.id))}
            className="min-h-10 rounded-full bg-brand-orange px-4 text-xs font-semibold text-white disabled:opacity-50"
          >
            {pending ? "جارٍ…" : "متابعة"}
          </button>
        )}
        {owner && canCreate && failed && (
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => retryOzonFailedAction(shipment.orderId, shipment.id))}
            className="min-h-10 rounded-full bg-brand-orange px-4 text-xs font-semibold text-white disabled:opacity-50"
          >
            إعادة المحاولة
          </button>
        )}
      </div>
      {owner && incomplete && !failed && (
        <p className="text-[11px] text-neutral-500">«متابعة» تتحقق أولاً من كل كرطونة بلا جواب، ولا تُنشئ أي طرد مكرّر.</p>
      )}
      {shipment.deliveryNoteSaved && (
        <p className="text-[11px] text-neutral-500">
          «تحميل التيكيتات PDF 100×100»: ملف واحد باسم الطلبية، صفحة 100×100 مم لكل كرطونة (التيكيت الرسمي نفسه بهامش 2 مم)، يُفتح
          مباشرة في تطبيق الطابعة بالمقاس الحقيقي (100%). يمكن تحميله في أي وقت — لا يُنشئ طروداً ولا بوناً جديداً ولا يغيّر الشحنة.
        </p>
      )}

      {owner && (
        <details open={cancelOpen} onToggle={(e) => setCancelOpen((e.target as HTMLDetailsElement).open)} className="text-xs text-neutral-600">
          <summary className="cursor-pointer">إلغاء الربط (بعد حذف الطرود من لوحة OzonExpress)</summary>
          <div className="mt-2 flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50 p-2">
            <p>OzonExpress لا تسمح بتعديل أو حذف طرد عبر الربط. احذف الطرود من لوحتهم أولاً، ثم اكتب السبب هنا.</p>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="السبب (مثلاً: مدينة خاطئة، حذفتُها من لوحة OzonExpress)"
              className="min-h-10 rounded-lg border border-neutral-300 px-2 text-sm"
            />
            <button
              type="button"
              disabled={pending || reason.trim().length < 3}
              onClick={() => run(() => cancelOzonShipmentAction(shipment.orderId, shipment.id, reason))}
              className="min-h-10 self-start rounded-full border border-red-400 bg-white px-4 font-semibold text-red-700 disabled:opacity-50"
            >
              إلغاء الربط
            </button>
          </div>
        </details>
      )}
    </div>
  );
}
