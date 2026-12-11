"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/Link";
import { previewBulkOrdersAction, runBulkOrdersAction } from "@/app/admin/(protected)/orders/actions";
import {
  BULK_ACTION_LABELS,
  BULK_CHUNK_SIZE,
  BULK_MAX_SELECTION,
  BULK_SKIP_LABELS,
  type BulkAction,
  type BulkOrderOutcome,
  type BulkPreview,
} from "@/lib/orders/bulkOrders.shared";
import {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_LABELS,
  CANCELLATION_REASON_REQUIRING_NOTE,
  ORDER_STATUS_BADGE_CLASSES,
  ORDER_STATUS_LABELS,
  type CancellationReason,
  type OrderStatus,
} from "@/lib/orders/orderStatus";
import { ORDER_SOURCE_BADGE_CLASSES, orderSourceLabel } from "@/lib/orders/orderSource";

export type BulkListOrder = {
  id: number;
  orderNumber: string;
  status: OrderStatus;
  source: string;
  customerName: string;
  customerCity: string;
  customerPhone: string;
  totalLabel: string;
  totalPending: boolean;
  createdAt: string;
  archivedAt: string | null;
  cancellationReason: string | null;
};

type Mode = "active" | "archived";

type Dialog =
  | { step: "preview"; action: BulkAction; ids: number[]; keys: string[]; preview: BulkPreview | null; error: string | null }
  | { step: "result"; action: BulkAction; ids: number[]; keys: string[]; outcomes: BulkOrderOutcome[]; lostChunks: number[] };

const DID_LABEL: Record<string, string> = {
  cancelled: "أُلغيت",
  archived: "أُرشفت",
  cancelled_archived: "أُلغيت وأُرشفت",
  unarchived: "أُخرجت من الأرشيف",
};

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
        (Number(c) ^ (Math.random() * 16) >> (Number(c) / 4)).toString(16)
      );
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * قائمة الطلبيات مع التحديد الجماعي (لصاحب الحساب وحده). نفس بطاقة الطلب
 * السابقة، مع مربع تحديد كبير يسهل لمسه على الهاتف، وشريط إجراءات ثابت
 * أسفل الشاشة. كل إجراء يمرّ بنافذة تأكيد تعرض ما سيُنفَّذ وما سيُستثنى
 * ولماذا — والخادم يعيد الحساب لحظة التنفيذ.
 */
export function OrdersBulkList({ orders, owner, mode }: { orders: BulkListOrder[]; owner: boolean; mode: Mode }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [reason, setReason] = useState<CancellationReason | "">("");
  const [note, setNote] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [, startTransition] = useTransition();

  const allIds = useMemo(() => orders.map((o) => o.id), [orders]);
  const allSelected = selected.size > 0 && selected.size === allIds.length;

  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(allIds));

  async function open(action: BulkAction) {
    const ids = allIds.filter((id) => selected.has(id));
    if (ids.length === 0) return;
    if (ids.length > BULK_MAX_SELECTION) {
      setDialog({ step: "preview", action, ids, keys: [], preview: null, error: `أقصى عدد في العملية ${BULK_MAX_SELECTION} طلبية.` });
      return;
    }
    // مفتاح لكل دفعة يُولَّد مرة واحدة عند فتح النافذة: ضغطة مزدوجة أو إعادة
    // محاولة بعد انقطاع تُرسل نفس المفاتيح، فلا يُنفَّذ شيء مرتين.
    const keys = chunk(ids, BULK_CHUNK_SIZE).map(() => newKey());
    setReason("");
    setNote("");
    setDialog({ step: "preview", action, ids, keys, preview: null, error: null });
    const res = await previewBulkOrdersAction(ids, action).catch(() => ({ ok: false as const, error: "تعذّر الاتصال — عاود المحاولة." }));
    setDialog((d) =>
      d && d.step === "preview" && d.ids === ids
        ? res.ok
          ? { ...d, preview: res.preview }
          : { ...d, error: res.error }
        : d
    );
  }

  const needsReason = dialog?.action === "cancel" || dialog?.action === "cancel_archive";
  const noteRequired = reason === CANCELLATION_REASON_REQUIRING_NOTE;
  const canConfirm =
    dialog?.step === "preview" &&
    !!dialog.preview &&
    dialog.preview.eligible > 0 &&
    !running &&
    (!needsReason || (reason !== "" && (!noteRequired || note.trim().length >= 3)));

  async function execute(onlyChunks?: number[]) {
    if (!dialog || running) return;
    const { action, ids, keys } = dialog;
    const chunks = chunk(ids, BULK_CHUNK_SIZE);
    const targets = onlyChunks ?? chunks.map((_, i) => i);
    const previous = dialog.step === "result" ? dialog.outcomes : [];
    const outcomes: BulkOrderOutcome[] = previous.filter((o) => !targets.some((i) => chunks[i].includes(o.orderId)));
    const lost: number[] = [];
    setRunning(true);
    setProgress({ done: 0, total: targets.length });
    for (const [n, i] of targets.entries()) {
      try {
        const res = await runBulkOrdersAction({
          action,
          orderIds: chunks[i],
          requestKey: keys[i],
          reason: needsReason ? (reason as CancellationReason) : null,
          note: note.trim() || null,
        });
        if (res.ok) outcomes.push(...res.outcomes);
        else {
          lost.push(i);
          for (const id of chunks[i]) outcomes.push({ orderId: id, orderNumber: null, result: "failed", error: res.error });
        }
      } catch {
        // انقطع الاتصال: لا نعرف إن نُفّذت الدفعة. إعادة المحاولة بنفس المفتاح
        // آمنة — الخادم يرجع النتيجة المحفوظة إن كانت قد تمّت.
        lost.push(i);
        for (const id of chunks[i]) {
          outcomes.push({ orderId: id, orderNumber: null, result: "failed", error: "انقطع الاتصال — أعد المحاولة، وما تمّ لن يتكرر." });
        }
      }
      setProgress({ done: n + 1, total: targets.length });
    }
    setRunning(false);
    setProgress(null);
    setDialog({ step: "result", action, ids, keys, outcomes, lostChunks: lost });
  }

  function closeResult() {
    setDialog(null);
    setSelected(new Set());
    startTransition(() => router.refresh());
  }

  const numberOf = (id: number) => orders.find((o) => o.id === id)?.orderNumber ?? `#${id}`;

  return (
    <>
      {owner && orders.length > 0 && (
        <label className="mt-3 flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 text-sm font-semibold text-neutral-700">
          <input type="checkbox" checked={allSelected} onChange={toggleAll} className="h-5 w-5 accent-brand-turquoise" />
          تحديد الكل ({orders.length})
        </label>
      )}

      <div className={`mt-3 flex flex-col gap-2 ${owner && selected.size > 0 ? "pb-40 sm:pb-24" : ""}`}>
        {orders.map((order) => (
          <div key={order.id} className="flex items-stretch gap-2">
            {owner && (
              <label
                className={`flex w-12 shrink-0 cursor-pointer items-center justify-center rounded-xl border bg-white ${
                  selected.has(order.id) ? "border-brand-turquoise bg-brand-turquoise-tint" : "border-neutral-200"
                }`}
                aria-label={`تحديد ${order.orderNumber}`}
              >
                <input
                  type="checkbox"
                  checked={selected.has(order.id)}
                  onChange={() => toggle(order.id)}
                  className="h-5 w-5 accent-brand-turquoise"
                />
              </label>
            )}
            <Link
              href={`/admin/orders/${order.id}`}
              prefetch={false}
              className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-white p-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span dir="ltr" className="font-mono text-sm font-semibold text-neutral-800">
                    {order.orderNumber}
                  </span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${ORDER_STATUS_BADGE_CLASSES[order.status]}`}>
                    {ORDER_STATUS_LABELS[order.status]}
                  </span>
                  {order.source !== "website" && (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
                        ORDER_SOURCE_BADGE_CLASSES[order.source as keyof typeof ORDER_SOURCE_BADGE_CLASSES] ??
                        "bg-neutral-100 text-neutral-600"
                      }`}
                    >
                      {orderSourceLabel(order.source)}
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-neutral-500">
                  {order.customerName} · {order.customerCity} · <span dir="ltr">{order.customerPhone}</span>
                </p>
                {mode === "archived" && (
                  <p className="mt-0.5 text-[11px] text-neutral-500">
                    أُرشفت {order.archivedAt ? new Date(order.archivedAt).toLocaleString("ar-MA") : ""}
                    {order.cancellationReason &&
                      ` · ${CANCELLATION_REASON_LABELS[order.cancellationReason as CancellationReason] ?? order.cancellationReason}`}
                  </p>
                )}
              </div>
              <div className="shrink-0 text-left text-sm font-semibold text-neutral-800">
                {order.totalLabel}
                {order.totalPending && <p className="text-[11px] font-normal text-amber-700">بلا توصيل بعد</p>}
                <p className="text-xs font-normal text-neutral-500">{new Date(order.createdAt).toLocaleString("ar-MA")}</p>
              </div>
            </Link>
          </div>
        ))}
      </div>

      {/* شريط الإجراءات — ثابت أسفل الشاشة، يظهر عند تحديد طلبية واحدة على الأقل. */}
      {owner && selected.size > 0 && !dialog && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-neutral-200 bg-white/95 p-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur">
          <div className="mx-auto flex max-w-5xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-bold text-neutral-800">{selected.size} محددة</span>
              <button type="button" onClick={() => setSelected(new Set())} className="min-h-11 px-2 text-sm font-semibold text-neutral-500 underline">
                إلغاء التحديد
              </button>
            </div>
            {mode === "active" ? (
              <div className="grid grid-cols-3 gap-2 sm:flex">
                <button type="button" onClick={() => open("cancel")} className="min-h-11 rounded-lg border border-red-300 bg-white px-3 text-xs font-semibold text-red-700 sm:text-sm">
                  إلغاء المحددة
                </button>
                <button type="button" onClick={() => open("archive")} className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-700 sm:text-sm">
                  أرشفة المحددة
                </button>
                <button type="button" onClick={() => open("cancel_archive")} className="min-h-11 rounded-lg bg-brand-orange px-3 text-xs font-semibold text-white sm:text-sm">
                  إلغاء وأرشفة
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => open("unarchive")} className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white">
                إخراج من الأرشيف
              </button>
            )}
          </div>
        </div>
      )}

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true">
          <div className="max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 sm:max-w-lg sm:rounded-2xl">
            <h2 className="text-base font-bold text-neutral-800">{BULK_ACTION_LABELS[dialog.action]}</h2>

            {dialog.step === "preview" && (
              <>
                {dialog.error ? (
                  <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{dialog.error}</p>
                ) : !dialog.preview ? (
                  <p className="mt-3 text-sm text-neutral-500">جارٍ فحص الطلبيات المحددة…</p>
                ) : (
                  <div className="mt-3 space-y-2 text-sm">
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg bg-neutral-50 p-2">
                        <div className="text-lg font-bold text-neutral-800">{dialog.preview.total}</div>
                        <div className="text-[11px] text-neutral-500">محددة</div>
                      </div>
                      <div className="rounded-lg bg-brand-turquoise-tint p-2">
                        <div className="text-lg font-bold text-brand-turquoise-dark">{dialog.preview.eligible}</div>
                        <div className="text-[11px] text-neutral-600">مؤهلة</div>
                      </div>
                      <div className="rounded-lg bg-amber-50 p-2">
                        <div className="text-lg font-bold text-amber-700">{dialog.preview.total - dialog.preview.eligible}</div>
                        <div className="text-[11px] text-neutral-600">مستثناة</div>
                      </div>
                    </div>
                    {dialog.preview.skipped.length > 0 && (
                      <ul className="rounded-lg border border-amber-200 bg-amber-50/50 p-2 text-xs text-neutral-700">
                        {dialog.preview.skipped.map((s) => (
                          <li key={s.reason}>
                            {s.count} × {BULK_SKIP_LABELS[s.reason]}
                          </li>
                        ))}
                      </ul>
                    )}
                    {dialog.action === "cancel_archive" && (
                      <p className="text-xs text-neutral-500">الملغاة مسبقاً تُؤرشف فقط، دون إرجاع مخزون ثانٍ.</p>
                    )}
                    {(dialog.action === "cancel" || dialog.action === "cancel_archive") && (
                      <p className="text-xs text-neutral-500">الإلغاء يُرجع المخزون المحجوز لكل طلبية مرة واحدة. الأرشفة لا تغيّر المخزون.</p>
                    )}
                  </div>
                )}

                {needsReason && dialog.preview && dialog.preview.eligible > 0 && (
                  <div className="mt-3 space-y-2">
                    <label className="block text-sm font-semibold text-neutral-700">
                      سبب الإلغاء
                      <select
                        value={reason}
                        onChange={(e) => setReason(e.target.value as CancellationReason | "")}
                        className="mt-1 min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm"
                      >
                        <option value="">اختر السبب…</option>
                        {CANCELLATION_REASONS.map((r) => (
                          <option key={r} value={r}>
                            {CANCELLATION_REASON_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-sm font-semibold text-neutral-700">
                      ملاحظة {noteRequired ? "(إلزامية)" : "(اختيارية)"}
                      <textarea
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        maxLength={500}
                        rows={2}
                        className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm"
                      />
                    </label>
                  </div>
                )}

                {progress && (
                  <p className="mt-3 text-sm font-semibold text-brand-turquoise-dark">
                    جارٍ التنفيذ… الدفعة {progress.done} من {progress.total}
                  </p>
                )}

                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    disabled={!canConfirm}
                    onClick={() => execute()}
                    className="min-h-11 flex-1 rounded-lg bg-brand-orange px-4 text-sm font-semibold text-white disabled:opacity-40"
                  >
                    {running ? "جارٍ التنفيذ…" : `تأكيد (${dialog.preview?.eligible ?? 0})`}
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setDialog(null)}
                    className="min-h-11 rounded-lg border border-neutral-300 px-4 text-sm font-semibold text-neutral-700 disabled:opacity-40"
                  >
                    رجوع
                  </button>
                </div>
              </>
            )}

            {dialog.step === "result" && (
              <>
                {(() => {
                  const done = dialog.outcomes.filter((o) => o.result === "done");
                  const skipped = dialog.outcomes.filter((o) => o.result === "skipped");
                  const failed = dialog.outcomes.filter((o) => o.result === "failed");
                  return (
                    <div className="mt-3 space-y-2 text-sm">
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="rounded-lg bg-green-50 p-2">
                          <div className="text-lg font-bold text-green-700">{done.length}</div>
                          <div className="text-[11px] text-neutral-600">تمّت</div>
                        </div>
                        <div className="rounded-lg bg-amber-50 p-2">
                          <div className="text-lg font-bold text-amber-700">{skipped.length}</div>
                          <div className="text-[11px] text-neutral-600">مستثناة</div>
                        </div>
                        <div className="rounded-lg bg-red-50 p-2">
                          <div className="text-lg font-bold text-red-700">{failed.length}</div>
                          <div className="text-[11px] text-neutral-600">فشلت</div>
                        </div>
                      </div>
                      {done.length > 0 && (
                        <p className="text-xs text-neutral-600">
                          {Object.entries(
                            done.reduce<Record<string, number>>((acc, o) => {
                              const did = (o as { did: string }).did;
                              acc[did] = (acc[did] ?? 0) + 1;
                              return acc;
                            }, {})
                          )
                            .map(([did, n]) => `${DID_LABEL[did] ?? did}: ${n}`)
                            .join(" · ")}
                        </p>
                      )}
                      {skipped.length + failed.length > 0 && (
                        <ul className="max-h-48 overflow-y-auto rounded-lg border border-neutral-200 p-2 text-xs">
                          {[...failed, ...skipped].map((o) => (
                            <li key={o.orderId} className="py-0.5">
                              <span dir="ltr" className="font-mono">{o.orderNumber ?? numberOf(o.orderId)}</span>
                              {" — "}
                              {o.result === "failed" ? <span className="text-red-700">{o.error}</span> : BULK_SKIP_LABELS[o.reason]}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })()}
                <div className="mt-4 flex gap-2">
                  {dialog.lostChunks.length > 0 && (
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => execute(dialog.lostChunks)}
                      className="min-h-11 flex-1 rounded-lg bg-brand-orange px-4 text-sm font-semibold text-white disabled:opacity-40"
                    >
                      {running ? "جارٍ…" : "إعادة المحاولة للفاشلة"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={running}
                    onClick={closeResult}
                    className="min-h-11 flex-1 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white disabled:opacity-40"
                  >
                    تمّ
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
