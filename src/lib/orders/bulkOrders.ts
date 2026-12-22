import type { Sql, TransactionSql } from "postgres";
import { sql } from "@/lib/db";
import { DeliveredParcelsError, deliveredParcelsMessage, restockOrderInTrx } from "@/lib/orders/restockOrder";
import {
  CANCELLATION_REASONS,
  CANCELLATION_REASON_REQUIRING_NOTE,
  SALE_CONFIRMED_STATUSES,
  UNCONFIRMED_STATUSES,
  type CancellationReason,
  type OrderStatus,
} from "@/lib/orders/orderStatus";
import {
  BULK_ACTIONS,
  BULK_CHUNK_SIZE,
  type BulkAction,
  type BulkOrderOutcome,
  type BulkPreview,
  type BulkRequest,
  type BulkRunResult,
  type BulkSkipReason,
} from "@/lib/orders/bulkOrders.shared";

/**
 * الإدارة الجماعية للطلبيات: إلغاء، أرشفة، إلغاء+أرشفة، إخراج من الأرشيف.
 *
 * المبادئ (كلها مفروضة هنا على الخادم، لا في الواجهة):
 *
 * - **مسار إلغاء واحد.** الإلغاء يمرّ بـ`restockOrderInTrx` نفسها التي
 *   يستعملها زرّ الإلغاء الفردي: قفل الصف، رفض ما أُلغي أو رجع، إرجاع
 *   السطور المحجوزة فقط مرة واحدة، وسجل الحالات.
 * - **كل طلبية في معاملتها.** فشل طلبية لا يُسقط الباقي ولا يترك نصف عمل:
 *   في «إلغاء وأرشفة» يقع الإلغاء والأرشفة معاً أو لا يقع شيء.
 * - **الأهلية تُحسب داخل المعاملة بعد القفل.** ما عرضته نافذة التأكيد
 *   معلومة فقط؛ طلبية أُكّدت في الأثناء تُستثنى لحظة التنفيذ.
 * - **الأرشفة لا تلمس المخزون ولا الحالة ولا أي تاريخ** — عمودان فقط.
 * - **لا تنفيذ مزدوج.** `request_key` فريد في `order_bulk_actions`.
 */

type Db = TransactionSql<Record<string, unknown>> | Sql<Record<string, unknown>>;

type OrderRow = {
  id: number;
  order_number: string;
  status: OrderStatus;
  confirmed_at: string | null;
  archived_at: string | null;
  carrier_linked: boolean;
};

type Plan = "cancel" | "archive" | "cancel_archive" | "unarchive";

async function loadOrders(db: Db, ids: number[], lock: boolean): Promise<OrderRow[]> {
  // الربط بالتوصيل: تسوية، أو تغيير تسوية، أو طرد رُبط يدوياً بالطلبية.
  const rows = lock
    ? await db<OrderRow[]>`
        select o.id, o.order_number, o.status, o.confirmed_at, o.archived_at,
          (exists (select 1 from public.carrier_order_settlements s where s.order_id = o.id)
            or exists (select 1 from public.carrier_settlement_changes c where c.order_id = o.id)
            or exists (select 1 from public.carrier_parcels p where p.manual_order_id = o.id)) as carrier_linked
        from public.orders o
        where o.id = any(${ids}::bigint[])
        for update of o
      `
    : await db<OrderRow[]>`
        select o.id, o.order_number, o.status, o.confirmed_at, o.archived_at,
          (exists (select 1 from public.carrier_order_settlements s where s.order_id = o.id)
            or exists (select 1 from public.carrier_settlement_changes c where c.order_id = o.id)
            or exists (select 1 from public.carrier_parcels p where p.manual_order_id = o.id)) as carrier_linked
        from public.orders o
        where o.id = any(${ids}::bigint[])
      `;
  return rows;
}

/** قرار واحد لطلبية واحدة — دالة صافية، مختبَرة وحدها. */
export function decideBulk(
  row: Pick<OrderRow, "status" | "confirmed_at" | "archived_at" | "carrier_linked">,
  action: BulkAction
): { plan: Plan } | { skip: BulkSkipReason } {
  if (action === "unarchive") {
    return row.archived_at ? { plan: "unarchive" } : { skip: "not_archived" };
  }
  if (row.archived_at) return { skip: "already_archived" };
  if (row.carrier_linked) return { skip: "carrier_linked" };
  if (row.status === "returned") return { skip: "returned" };

  if (action === "archive") {
    return row.status === "cancelled" ? { plan: "archive" } : { skip: "not_cancelled" };
  }

  // cancel / cancel_archive
  if (row.status === "cancelled") {
    return action === "cancel_archive" ? { plan: "archive" } : { skip: "already_cancelled" };
  }
  if (SALE_CONFIRMED_STATUSES.includes(row.status)) return { skip: "confirmed" };
  if (!UNCONFIRMED_STATUSES.includes(row.status)) return { skip: "confirmed" };
  // رجعت إلى «جديد» بعد تأكيد سابق (البيعة أُرسلت إلى Meta): لا إلغاء جماعي.
  if (row.confirmed_at) return { skip: "previously_confirmed" };
  return { plan: action === "cancel_archive" ? "cancel_archive" : "cancel" };
}

export function validateBulkRequest(
  req: BulkRequest
): { ok: true; ids: number[]; reason: CancellationReason | null; note: string | null } | { ok: false; error: string } {
  if (!BULK_ACTIONS.includes(req.action)) return { ok: false, error: "إجراء غير معروف." };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(req.requestKey ?? ""))) {
    return { ok: false, error: "مفتاح العملية غير صالح." };
  }
  const ids = Array.from(new Set((req.orderIds ?? []).map(Number))).filter((n) => Number.isInteger(n) && n > 0);
  if (ids.length === 0) return { ok: false, error: "لم تُحدَّد أي طلبية." };
  if (ids.length > BULK_CHUNK_SIZE) return { ok: false, error: `أقصى عدد في الدفعة الواحدة ${BULK_CHUNK_SIZE}.` };

  const note = typeof req.note === "string" && req.note.trim() ? req.note.trim() : null;
  if (note && note.length > 500) return { ok: false, error: "الملاحظة طويلة جداً (500 حرف كحد أقصى)." };

  let reason: CancellationReason | null = null;
  if (req.action === "cancel" || req.action === "cancel_archive") {
    if (!req.reason || !(CANCELLATION_REASONS as readonly string[]).includes(req.reason)) {
      return { ok: false, error: "اختر سبب الإلغاء." };
    }
    reason = req.reason;
    if (reason === CANCELLATION_REASON_REQUIRING_NOTE && (!note || note.length < 3)) {
      return { ok: false, error: "«سبب آخر» يحتاج ملاحظة توضّحه." };
    }
  }
  return { ok: true, ids, reason, note };
}

/** معاينة لنافذة التأكيد — بلا قفل وبلا أي كتابة. */
export async function previewBulkOrders(orderIds: number[], action: BulkAction): Promise<BulkPreview> {
  const ids = Array.from(new Set(orderIds.map(Number))).filter((n) => Number.isInteger(n) && n > 0);
  const rows = ids.length ? await loadOrders(sql, ids, false) : [];
  const found = new Map(rows.map((r) => [r.id, r]));
  const counts = new Map<BulkSkipReason, number>();
  let eligible = 0;
  for (const id of ids) {
    const row = found.get(id);
    const decision = row ? decideBulk(row, action) : ({ skip: "not_found" } as const);
    if ("plan" in decision) eligible++;
    else counts.set(decision.skip, (counts.get(decision.skip) ?? 0) + 1);
  }
  return {
    total: ids.length,
    eligible,
    skipped: [...counts.entries()].map(([reason, count]) => ({ reason, count })),
  };
}

async function archiveInTrx(trx: Db, orderId: number, actor: string, bulkId: number): Promise<void> {
  const updated = await trx`
    update public.orders set archived_at = now(), archived_by = ${actor}
    where id = ${orderId} and status = 'cancelled' and archived_at is null
  `;
  if (updated.count !== 1) throw new Error("ARCHIVE_RACE");
  await trx`
    insert into public.order_status_history (order_id, status, note, changed_by)
    values (${orderId}, 'cancelled', ${`أرشفة الطلبية (عملية جماعية #${bulkId})`}, ${actor})
  `;
}

async function unarchiveInTrx(trx: Db, orderId: number, actor: string, bulkId: number): Promise<void> {
  await trx`
    update public.orders set archived_at = null, archived_by = null
    where id = ${orderId} and archived_at is not null
  `;
  await trx`
    insert into public.order_status_history (order_id, status, note, changed_by)
    select ${orderId}, status, ${`إخراج من الأرشيف دون تغيير الحالة (عملية #${bulkId})`}, ${actor}
    from public.orders where id = ${orderId}
  `;
}

export type BulkRunOptions = {
  /** للاختبار فقط: يُستدعى قبل معالجة كل طلبية (محاكاة انقطاع/تزامن). */
  beforeEach?: (orderId: number) => Promise<void> | void;
};

export async function runBulkOrders(
  req: BulkRequest,
  actor: string,
  options: BulkRunOptions = {}
): Promise<BulkRunResult> {
  const valid = validateBulkRequest(req);
  if (!valid.ok) return valid;
  const { ids, reason, note } = valid;

  // حجز المفتاح أولاً: ضغطة ثانية أو إعادة إرسال بنفس المفتاح لا تُنفَّذ.
  const [claimed] = await sql<{ id: number }[]>`
    insert into public.order_bulk_actions (request_key, action, cancellation_reason, note, requested_ids, actor)
    values (${req.requestKey}, ${req.action}, ${reason}, ${note}, ${ids}::bigint[], ${actor})
    on conflict (request_key) do nothing
    returning id
  `;
  if (!claimed) {
    const [existing] = await sql<{ state: string; outcomes: BulkOrderOutcome[] }[]>`
      select state, outcomes from public.order_bulk_actions where request_key = ${req.requestKey}
    `;
    if (existing?.state === "done") return { ok: true, outcomes: existing.outcomes, replayed: true };
    return { ok: false, error: "هذه العملية قيد التنفيذ أو سبق إرسالها — حدّث الصفحة للاطلاع على النتيجة." };
  }
  const bulkId = claimed.id;

  const outcomes: BulkOrderOutcome[] = [];
  for (const orderId of ids) {
    let outcome: BulkOrderOutcome;
    try {
      await options.beforeEach?.(orderId);
      outcome = await sql.begin(async (trx) => {
        const [row] = await loadOrders(trx, [orderId], true);
        if (!row) return { orderId, orderNumber: null, result: "skipped", reason: "not_found" } as const;
        const decision = decideBulk(row, req.action);
        if ("skip" in decision) {
          return { orderId, orderNumber: row.order_number, result: "skipped", reason: decision.skip } as const;
        }
        switch (decision.plan) {
          case "cancel":
            await restockOrderInTrx(trx, orderId, actor, note, "cancelled", reason);
            return { orderId, orderNumber: row.order_number, result: "done", did: "cancelled" } as const;
          case "cancel_archive":
            await restockOrderInTrx(trx, orderId, actor, note, "cancelled", reason);
            await archiveInTrx(trx, orderId, actor, bulkId);
            return { orderId, orderNumber: row.order_number, result: "done", did: "cancelled_archived" } as const;
          case "archive":
            await archiveInTrx(trx, orderId, actor, bulkId);
            return { orderId, orderNumber: row.order_number, result: "done", did: "archived" } as const;
          case "unarchive":
            await unarchiveInTrx(trx, orderId, actor, bulkId);
            return { orderId, orderNumber: row.order_number, result: "done", did: "unarchived" } as const;
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "ALREADY_RESTOCKED") {
        outcome = { orderId, orderNumber: null, result: "skipped", reason: "already_cancelled" };
      } else if (error instanceof DeliveredParcelsError) {
        outcome = { orderId, orderNumber: null, result: "failed", error: deliveredParcelsMessage(error.delivered, error.total) };
      } else {
        console.error(`runBulkOrders: فشل الطلب ${orderId}`, error);
        outcome = { orderId, orderNumber: null, result: "failed", error: "تعذّر التنفيذ (مشكلة اتصال أو تعارض) — لم يتغيّر شيء في هذه الطلبية." };
      }
    }
    outcomes.push(outcome);
    // الأثر يُكتب بعد كل طلبية: انقطاعٌ في الوسط لا يمحو ما تمّ.
    await sql`
      update public.order_bulk_actions set outcomes = outcomes || ${sql.json([outcome] as never)}::jsonb
      where id = ${bulkId}
    `.catch((error) => console.error("runBulkOrders: تعذّر تحديث السجل", error));
  }

  await sql`
    update public.order_bulk_actions set state = 'done', finished_at = now() where id = ${bulkId}
  `.catch((error) => console.error("runBulkOrders: تعذّر إغلاق السجل", error));

  return { ok: true, outcomes, replayed: false };
}
