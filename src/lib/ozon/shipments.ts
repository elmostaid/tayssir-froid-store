import { sql } from "@/lib/db";
import { toLocalMoroccanPhone } from "@/lib/phone";
import { compareCities } from "@/lib/settlements/cityMatch";
import type { CallResult, OzonClient, ParcelInfo } from "@/lib/ozon/client";
import { canCreateForOrder, canCreateParcels, MAX_PARCELS_PER_ORDER, OZON_PARCEL_DEFAULTS } from "@/lib/ozon/config";
import { checkSplit, declaredValueCents, equalSplitCents, toCents } from "@/lib/ozon/codSplit";
import { isFinalOzonStatus, mapOzonStatus, type OzonStatusCategory } from "@/lib/ozon/status";
import { ourTrackingNumber } from "@/lib/ozon/trackingNumber";

/**
 * إرساليات OzonExpress — كل منطق الإنشاء والتحقق والتتبع هنا.
 *
 * ما **لا** يفعله هذا الملف أبداً: تغيير حالة الطلبية، أو المخزون، أو
 * actual_delivery_cost، أو أي جدول تسويات. إنشاء الطرود ليس «إرسالاً»: المالك
 * يغيّر الحالة إلى «تم الإرسال» حين يستلم الموزّع السلعة فعلاً. الشيء الوحيد
 * الذي يُكتب في الطلبية هو carton_count = عدد الطرود المُنشأة (حقل موجود
 * أصلاً تستعمله التسويات).
 *
 * منع التكرار، بالترتيب:
 *   1. كل كرطونة تُكتب في القاعدة (pending) **قبل** أي نداء، برقم تتبع نختاره نحن.
 *   2. لا تُرسَل إلا بعد «حجزها» ذرّياً (pending → sending): نقرتان أو تبويبان
 *      لا يرسلان نفس الكرطونة مرتين.
 *   3. لا جواب = unknown. لا إعادة قبل سؤال OzonExpress بـparcel-info عن رقمنا:
 *      موجود ← created؛ غير موجود (جواب صريح) ← pending فيُعاد بنفس الرقم؛
 *      غير ذلك ← يبقى unknown وننتظر.
 *   4. قيود فريدة في القاعدة (إرسالية فعّالة لكل طلبية، رقم تتبع فريد).
 */

export const SENDABLE_STATUSES = ["confirmed", "preparing"] as const;
// نبدأ إرسال كرطونة جديدة فقط قبل 25 ثانية، والبون قبل 30 (مهلة كل نداء 8
// ثوانٍ): ينتهي الطلب دائماً قبل حدّ 60 ثانية، والباقي يُكمَل بـ«متابعة».
const DEFAULT_BUDGET_MS = 25_000;
const DELIVERY_NOTE_DEADLINE_MS = 30_000;
const STALE_SENDING_MINUTES = 2;

export type ParcelRequestState = "pending" | "sending" | "created" | "failed" | "unknown";

export type ShipmentParcel = {
  id: number;
  seq: number;
  codCents: number;
  declaredValueCents: number | null;
  trackingNumber: string;
  requestState: ParcelRequestState;
  attempts: number;
  lastError: string | null;
  deliveredPriceCents: number | null;
  ozonStatus: OzonStatusCategory | null;
  ozonStatusRaw: string | null;
  ozonStatusAt: string | null;
};

export type Shipment = {
  id: number;
  orderId: number;
  generation: number;
  status: "active" | "cancelled";
  cityId: number;
  cityName: string;
  codTotalCents: number;
  codMode: "equal" | "manual";
  parcelCount: number;
  estimatedFeeCents: number | null;
  /** Commentaire على كل تيكيت (نفس النص لكل الكرطونات). null = فارغ. */
  parcelNote: string | null;
  deliveryNoteRef: string | null;
  deliveryNoteSaved: boolean;
  createdBy: string | null;
  createdAt: string;
  parcels: ShipmentParcel[];
};

export type RunSummary = {
  total: number;
  created: number;
  pending: number;
  unknown: number;
  failed: number;
  deliveryNote: "saved" | "pending";
  /** جملة واحدة للمالك. */
  message: string;
};

export type OrderForShipping = {
  id: number;
  orderNumber: string;
  status: string;
  customerName: string;
  customerPhone: string;
  customerCity: string;
  customerAddress: string | null;
  /**
   * المبلغ المحصَّل من الزبون = المنتجات + مصاريف التوصيل. null **فقط** حين
   * مصاريف التوصيل غير محدَّدة (NULL). صفر درهم قيمة صحيحة: المبلغ = المنتجات.
   */
  payableCents: number | null;
  /** مصاريف التوصيل المحصَّلة من الزبون؛ null = غير محدَّدة (≠ 0). */
  deliveryFeeCents: number | null;
  /** ما دفعناه فعلاً لشركة التوصيل — من الفاتورة وحدها. null = غير مسجَّلة بعد. */
  actualDeliveryCostCents: number | null;
  itemsSubtotalCents: number;
  cartonCount: number | null;
  unreservedLines: number;
};

// ───────────────────────── قراءة ─────────────────────────

type Db = typeof sql;

export async function loadOrderForShipping(orderId: number, db: Db = sql, lock = false): Promise<OrderForShipping | null> {
  const rows = lock
    ? await db<OrderRow[]>`
        select o.id, o.order_number, o.status, o.customer_name, o.customer_phone, o.customer_city,
          o.customer_address, o.final_total, o.items_subtotal, o.delivery_fee, o.actual_delivery_cost, o.carton_count,
          (select count(*)::int from public.order_items i where i.order_id = o.id and i.line_status <> 'reserved') as unreserved
        from public.orders o where o.id = ${orderId} for update`
    : await db<OrderRow[]>`
        select o.id, o.order_number, o.status, o.customer_name, o.customer_phone, o.customer_city,
          o.customer_address, o.final_total, o.items_subtotal, o.delivery_fee, o.actual_delivery_cost, o.carton_count,
          (select count(*)::int from public.order_items i where i.order_id = o.id and i.line_status <> 'reserved') as unreserved
        from public.orders o where o.id = ${orderId}`;
  const r = rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    orderNumber: r.order_number,
    status: r.status,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    customerCity: r.customer_city,
    customerAddress: r.customer_address,
    payableCents: payableOf(r),
    deliveryFeeCents: r.delivery_fee === null ? null : toCents(r.delivery_fee),
    actualDeliveryCostCents: r.actual_delivery_cost === null ? null : toCents(r.actual_delivery_cost),
    itemsSubtotalCents: toCents(r.items_subtotal),
    cartonCount: r.carton_count,
    unreservedLines: r.unreserved,
  };
}
type OrderRow = {
  id: number;
  order_number: string;
  status: string;
  customer_name: string;
  customer_phone: string;
  customer_city: string;
  customer_address: string | null;
  final_total: string | null;
  items_subtotal: string;
  delivery_fee: string | null;
  actual_delivery_cost: string | null;
  carton_count: number | null;
  unreserved: number;
};

/**
 * القرار بـdelivery_fee نفسه، لا بـfinal_total: NULL = غير محدَّدة (لا إنشاء)،
 * و0 درهم = توصيل مجاني للزبون (المبلغ = المنتجات). final_total يُستعمل إن
 * وُجد، وإلا يُحسب — فطلبية قديمة بمصاريف 0 وإجمالي فارغ لا تُرفض خطأً.
 */
function payableOf(r: { final_total: string | null; items_subtotal: string; delivery_fee: string | null }): number | null {
  if (r.delivery_fee === null) return null;
  if (r.final_total !== null) return toCents(r.final_total);
  return toCents(r.items_subtotal) + toCents(r.delivery_fee);
}

/** لماذا لا يمكن إنشاء الطرود الآن — قائمة فارغة = جاهزة. خالصة. */
export function shippingBlockers(order: OrderForShipping): string[] {
  const out: string[] = [];
  if (!(SENDABLE_STATUSES as readonly string[]).includes(order.status)) {
    out.push("الطلبية يجب أن تكون «تم التأكيد» أو «قيد التجهيز».");
  }
  if (order.unreservedLines > 0) out.push("فيها سطر بلا حجز مخزون — صحّحه أولاً.");
  if (!toLocalMoroccanPhone(order.customerPhone)) out.push("هاتف الزبون غير مغربي صالح.");
  if (!order.customerAddress?.trim()) out.push("عنوان الزبون فارغ.");
  if (order.payableCents === null) {
    out.push("مصاريف التوصيل المحصَّلة من الزبون غير محدَّدة — حدّدها أولاً (0 درهم مقبول للتوصيل المجاني).");
  }
  return out;
}

export async function getActiveShipment(orderId: number, db: Db = sql): Promise<Shipment | null> {
  const [s] = await db<ShipmentRow[]>`
    select * from public.ozon_shipments where order_id = ${orderId} and status = 'active'
  `;
  return s ? withParcels(s, db) : null;
}

async function getShipment(shipmentId: number, db: Db = sql): Promise<Shipment | null> {
  const [s] = await db<ShipmentRow[]>`select * from public.ozon_shipments where id = ${shipmentId}`;
  return s ? withParcels(s, db) : null;
}

type ShipmentRow = {
  id: number;
  order_id: number;
  generation: number;
  status: "active" | "cancelled";
  ozon_city_id: number;
  city_name: string;
  cod_total: string;
  cod_mode: "equal" | "manual";
  parcel_count: number;
  estimated_fee: string | null;
  parcel_note?: string | null;
  delivery_note_ref: string | null;
  dn_parcels_added_at: Date | null;
  dn_saved_at: Date | null;
  created_by: string | null;
  created_at: Date;
};

async function withParcels(s: ShipmentRow, db: Db): Promise<Shipment> {
  const parcels = await db<
    {
      id: number;
      seq: number;
      cod_amount: string;
      declared_value: string | null;
      tracking_number: string;
      request_state: ParcelRequestState;
      attempts: number;
      last_error: string | null;
      delivered_price: string | null;
      ozon_status: OzonStatusCategory | null;
      ozon_status_raw: string | null;
      ozon_status_at: Date | null;
    }[]
  >`select * from public.ozon_parcels where shipment_id = ${s.id} order by seq`;
  return {
    id: Number(s.id),
    orderId: Number(s.order_id),
    generation: s.generation,
    status: s.status,
    cityId: s.ozon_city_id,
    cityName: s.city_name,
    codTotalCents: toCents(s.cod_total),
    codMode: s.cod_mode,
    parcelCount: s.parcel_count,
    estimatedFeeCents: s.estimated_fee === null ? null : toCents(s.estimated_fee),
    parcelNote: s.parcel_note ?? null,
    deliveryNoteRef: s.delivery_note_ref,
    deliveryNoteSaved: s.dn_saved_at !== null,
    createdBy: s.created_by,
    createdAt: s.created_at.toISOString(),
    parcels: parcels.map((p) => ({
      id: Number(p.id),
      seq: p.seq,
      codCents: toCents(p.cod_amount),
      declaredValueCents: p.declared_value === null ? null : toCents(p.declared_value),
      trackingNumber: p.tracking_number,
      requestState: p.request_state,
      attempts: p.attempts,
      lastError: p.last_error,
      deliveredPriceCents: p.delivered_price === null ? null : toCents(p.delivered_price),
      ozonStatus: p.ozon_status,
      ozonStatusRaw: p.ozon_status_raw,
      ozonStatusAt: p.ozon_status_at ? p.ozon_status_at.toISOString() : null,
    })),
  };
}

// ───────────────────────── المدن ─────────────────────────

export function cityKey(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0640]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export type CityOption = { id: number; name: string; deliveredPriceCents: number };

/** يملأ ozon_cities من OzonExpress إن كانت فارغة أو قديمة (> 7 أيام). */
export async function ensureCitiesSynced(client: OzonClient): Promise<void> {
  const [state] = await sql<{ n: number; newest: Date | null }[]>`
    select count(*)::int as n, max(synced_at) as newest from public.ozon_cities where active
  `;
  const fresh = state.n > 0 && state.newest && Date.now() - state.newest.getTime() < 7 * 24 * 3600 * 1000;
  if (fresh) return;
  const result = await client.cities();
  if (result.kind !== "ok") return;
  const rows = result.value.map((c) => ({
    id: c.id,
    ref: c.ref,
    name: c.name,
    delivered_price: c.deliveredPrice,
    refused_price: c.refusedPrice,
    returned_price: c.returnedPrice,
  }));
  await sql.begin(async (trx) => {
    await trx`
      insert into public.ozon_cities ${trx(rows, "id", "ref", "name", "delivered_price", "refused_price", "returned_price")}
      on conflict (id) do update set ref = excluded.ref, name = excluded.name,
        delivered_price = excluded.delivered_price, refused_price = excluded.refused_price,
        returned_price = excluded.returned_price, active = true, synced_at = now()
    `;
    await trx`update public.ozon_cities set active = false where id <> all(${rows.map((r) => r.id)})`;
  });
}

/**
 * كل المدن + اقتراحات مرتّبة لمدينة الطلبية. **لا اختيار تلقائي**، إلا
 * اختيار بشري سابق لنفس النص (remembered)، ويبقى ظاهراً قابلاً للتغيير.
 * السبب: مقارنة الحروف الساكنة تعطي «وجدة» ← El Jadida قبل Oujda.
 */
export async function cityOptionsFor(orderCity: string): Promise<{
  cities: CityOption[];
  suggestedIds: number[];
  rememberedId: number | null;
}> {
  const rows = await sql<{ id: number; name: string; delivered_price: string }[]>`
    select id, name, delivered_price from public.ozon_cities where active order by name
  `;
  const cities = rows.map((r) => ({ id: r.id, name: r.name, deliveredPriceCents: toCents(r.delivered_price) }));
  const [remembered] = await sql<{ ozon_city_id: number }[]>`
    select c.ozon_city_id from public.ozon_city_choices c join public.ozon_cities z on z.id = c.ozon_city_id and z.active
    where c.city_key = ${cityKey(orderCity)}
  `;
  const key = cityKey(orderCity);
  const suggested = cities
    .filter((c) => cityKey(c.name) === key || compareCities(c.name, orderCity) === "match")
    .sort((a, b) => Number(cityKey(b.name) === key) - Number(cityKey(a.name) === key) || a.name.length - b.name.length)
    .slice(0, 6)
    .map((c) => c.id);
  return { cities, suggestedIds: suggested, rememberedId: remembered?.ozon_city_id ?? null };
}

// ───────────────────────── الإنشاء ─────────────────────────

export type CreateShipmentInput = {
  orderId: number;
  cityId: number;
  parcelCount: number;
  codMode: "equal" | "manual";
  /** للـmanual فقط: مبلغ كل كرطونة بالسنتيم، بالترتيب. */
  amountsCents?: number[];
  /** ملاحظة اختيارية تُرسل كما هي في Commentaire لكل الكرطونات. فارغة = بلا ملاحظة. */
  note?: string | null;
  actor: string;
};

export const PARCEL_NOTE_MAX = 200;

/** الملاحظة كما ستُرسل: مسافات وأسطر موحَّدة، فارغة ← null. */
export function normalizeParcelNote(raw: string | null | undefined): string | null {
  const v = (raw ?? "").replace(/\s+/g, " ").trim();
  return v === "" ? null : v;
}

export type ShipmentActionResult =
  | { ok: true; shipmentId: number; summary: RunSummary }
  | { ok: false; error: string };

export async function createOzonShipment(
  input: CreateShipmentInput,
  client: OzonClient,
  options: { budgetMs?: number } = {},
): Promise<ShipmentActionResult> {
  if (!canCreateParcels(client.mode)) return { ok: false, error: "إنشاء الطرود معطّل في هذا الوضع (OZON_MODE)." };
  const n = input.parcelCount;
  const note = normalizeParcelNote(input.note);
  if (note !== null && [...note].length > PARCEL_NOTE_MAX) {
    return { ok: false, error: `الملاحظة أطول من ${PARCEL_NOTE_MAX} حرف — اختصرها.` };
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARCELS_PER_ORDER) {
    return { ok: false, error: `عدد الكرطونات بين 1 و${MAX_PARCELS_PER_ORDER}.` };
  }

  let shipmentId: number;
  try {
    shipmentId = await sql.begin(async (trx) => {
      const order = await loadOrderForShipping(input.orderId, trx as unknown as Db, true);
      if (!order) throw new UserError("الطلبية غير موجودة.");
      const blockers = shippingBlockers(order);
      if (blockers.length > 0) throw new UserError(blockers.join(" "));
      if (!canCreateForOrder(client.mode, order.orderNumber)) {
        throw new UserError(`الإنشاء الحقيقي مقصور على طلبيات التجربة (OZON_LIVE_ORDERS)، و${order.orderNumber} ليست منها.`);
      }

      const [city] = await trx<{ id: number; name: string; delivered_price: string }[]>`
        select id, name, delivered_price from public.ozon_cities where id = ${input.cityId} and active
      `;
      if (!city) throw new UserError("اختر مدينة OzonExpress من القائمة.");

      const total = order.payableCents!;
      const amounts = input.codMode === "equal" ? equalSplitCents(total, n) : (input.amountsCents ?? []);
      if (amounts.length !== n) throw new UserError("أدخل مبلغ كل كرطونة.");
      const check = checkSplit(total, amounts);
      if (!check.ok) throw new UserError(check.message);

      const [active] = await trx`select id from public.ozon_shipments where order_id = ${order.id} and status = 'active'`;
      if (active) throw new UserError("لهذه الطلبية طرود مسجّلة أصلاً — لا إنشاء مرة ثانية.");
      const [{ next }] = await trx<{ next: number }[]>`
        select coalesce(max(generation), 0) + 1 as next from public.ozon_shipments where order_id = ${order.id}
      `;
      const phone = toLocalMoroccanPhone(order.customerPhone)!;
      const estimated = toCents(city.delivered_price) * n;

      const [s] = await trx<{ id: number }[]>`
        insert into public.ozon_shipments (order_id, generation, ozon_city_id, city_name, receiver, phone, address,
          cod_total, cod_mode, parcel_count, estimated_fee, parcel_note, created_by)
        values (${order.id}, ${next}, ${city.id}, ${city.name}, ${order.customerName.trim().slice(0, 200)}, ${phone},
          ${order.customerAddress!.trim().slice(0, 500)}, ${total / 100}, ${input.codMode}, ${n}, ${estimated / 100}, ${note}, ${input.actor})
        returning id
      `;
      const goodsShare = Math.ceil(order.itemsSubtotalCents / n);
      for (let i = 0; i < n; i++) {
        const declared = declaredValueCents(amounts[i], goodsShare);
        await trx`
          insert into public.ozon_parcels (shipment_id, seq, cod_amount, declared_value, tracking_number)
          values (${s.id}, ${i + 1}, ${amounts[i] / 100}, ${declared === null ? null : declared / 100},
            ${ourTrackingNumber(order.orderNumber, next, i + 1)})
        `;
      }
      // تذكّر الاختيار البشري لنص هذه المدينة.
      await trx`
        insert into public.ozon_city_choices (city_key, ozon_city_id, chosen_by)
        values (${cityKey(order.customerCity)}, ${city.id}, ${input.actor})
        on conflict (city_key) do update set ozon_city_id = excluded.ozon_city_id, chosen_by = excluded.chosen_by,
          chosen_at = now(), uses = public.ozon_city_choices.uses + 1
      `;
      return Number(s.id);
    });
  } catch (error) {
    if (error instanceof UserError) return { ok: false, error: error.message };
    if (isUniqueViolation(error)) return { ok: false, error: "لهذه الطلبية طرود مسجّلة أصلاً — لا إنشاء مرة ثانية." };
    throw error;
  }

  const summary = await runShipment(shipmentId, client, options);
  return { ok: true, shipmentId, summary };
}

/**
 * يُكمل إرسالية: يتحقق من «المجهولة»، يرسل المعلّقة، ثم البون. آمن للتكرار:
 * يُستدعى من زر «متابعة» كم مرة شئت دون أي طرد مكرّر.
 */
export async function runShipment(
  shipmentId: number,
  client: OzonClient,
  options: { budgetMs?: number } = {},
): Promise<RunSummary> {
  const started = Date.now();
  const budget = options.budgetMs ?? DEFAULT_BUDGET_MS;
  let shipment = await getShipment(shipmentId);
  if (!shipment || shipment.status !== "active") return summarize(shipment, "الإرسالية ملغاة أو غير موجودة.");
  if (!canCreateParcels(client.mode)) return summarize(shipment, "الإنشاء معطّل في هذا الوضع.");

  // 1. «قيد الإرسال» منذ أكثر من دقيقتين = انقطع الطلب ولم نعرف النتيجة.
  await sql`
    update public.ozon_parcels set request_state = 'unknown', last_error = 'انقطع الطلب قبل وصول الجواب'
    where shipment_id = ${shipmentId} and request_state = 'sending'
      and sending_at < now() - make_interval(mins => ${STALE_SENDING_MINUTES})
  `;

  // 2. التحقق من المجهولة قبل أي إرسال.
  shipment = (await getShipment(shipmentId))!;
  for (const p of shipment.parcels.filter((x) => x.requestState === "unknown")) {
    const t0 = Date.now();
    const r = await client.parcelInfo(p.trackingNumber);
    if (r.kind === "ok") {
      await markCreated(p.id, r.value);
      await log(client.mode, "parcel-info", shipmentId, p.id, r.httpStatus, "ok", t0, `C${p.seq}: موجود عند OzonExpress`);
    } else if (r.kind === "not_found") {
      await sql`update public.ozon_parcels set request_state = 'pending', last_error = null where id = ${p.id} and request_state = 'unknown'`;
      await log(client.mode, "parcel-info", shipmentId, p.id, r.httpStatus, "ok", t0, `C${p.seq}: غير موجود — يُعاد إرساله بنفس الرقم`);
    } else {
      await log(client.mode, "parcel-info", shipmentId, p.id, r.httpStatus, "unknown", t0, `C${p.seq}: ${r.message}`);
    }
  }
  shipment = (await getShipment(shipmentId))!;
  if (shipment.parcels.some((x) => x.requestState === "unknown")) {
    return summarize(shipment, "تعذّر التأكد من بعض الكرطونات عند OzonExpress — لم يُرسَل شيء جديد. أعد «المتابعة» بعد قليل.");
  }

  // 3. إرسال المعلّقة بالترتيب، في حدود الميزانية الزمنية.
  const rcv = await receiverOf(shipmentId);
  for (const p of shipment.parcels.filter((x) => x.requestState === "pending")) {
    if (Date.now() - started > budget) break;
    const [claimed] = await sql<{ id: number }[]>`
      update public.ozon_parcels set request_state = 'sending', attempts = attempts + 1, sending_at = now(), last_error = null
      where id = ${p.id} and request_state = 'pending' returning id
    `;
    if (!claimed) continue; // تبويب آخر أخذها.
    const t0 = Date.now();
    const r = await client.addParcel({
      trackingNumber: p.trackingNumber,
      receiver: rcv.receiver,
      phone: rcv.phone,
      cityId: shipment.cityId,
      address: rcv.address,
      // Commentaire = ملاحظة المالك كما هي (أو فارغ). لا رقم طلبية ولا رقم كرطونة تلقائياً:
      // الربط الداخلي محفوظ في ozon_shipments.order_id وفي رقم التتبع.
      note: shipment.parcelNote ?? "",
      price: p.codCents / 100,
      declaredValue: p.declaredValueCents === null ? null : p.declaredValueCents / 100,
      ...OZON_PARCEL_DEFAULTS,
    });
    if (r.kind === "ok") {
      await markCreated(p.id, r.value);
      await log(client.mode, "add-parcel", shipmentId, p.id, r.httpStatus, "ok", t0, `C${p.seq}/${shipment.parcelCount}: أُنشئ`);
    } else {
      const state = r.kind === "rejected" ? "failed" : "unknown";
      await sql`update public.ozon_parcels set request_state = ${state}, last_error = ${r.message.slice(0, 500)} where id = ${p.id}`;
      await log(client.mode, "add-parcel", shipmentId, p.id, r.httpStatus, r.kind, t0, `C${p.seq}/${shipment.parcelCount}: ${r.message}`);
      break; // لا نواصل على اتصال معطوب أو رفض: الحالة تبقى واضحة.
    }
  }

  // 4. البون وعدد الكرطونات، حين تُنشأ كلها.
  shipment = (await getShipment(shipmentId))!;
  if (shipment.parcels.every((x) => x.requestState === "created")) {
    await sql`
      update public.orders set carton_count = ${shipment.parcelCount}
      where id = ${shipment.orderId} and carton_count is distinct from ${shipment.parcelCount}
    `;
    const noteDeadline = budget + (DELIVERY_NOTE_DEADLINE_MS - DEFAULT_BUDGET_MS);
    if (Date.now() - started <= noteDeadline) await ensureDeliveryNote(shipment, client);
    shipment = (await getShipment(shipmentId))!;
  }
  return summarize(shipment);
}

async function receiverOf(shipmentId: number) {
  const [r] = await sql<{ receiver: string; phone: string; address: string; order_number: string }[]>`
    select s.receiver, s.phone, s.address, o.order_number
    from public.ozon_shipments s join public.orders o on o.id = s.order_id where s.id = ${shipmentId}
  `;
  return { receiver: r.receiver, phone: r.phone, address: r.address, orderNumber: r.order_number };
}

async function markCreated(parcelId: number, info: ParcelInfo) {
  await sql`
    update public.ozon_parcels set request_state = 'created', confirmed_at = coalesce(confirmed_at, now()), last_error = null,
      tracking_number = ${info.trackingNumber},
      delivered_price = ${info.deliveredPrice}, refused_price = ${info.refusedPrice}, returned_price = ${info.returnedPrice},
      ozon_status = coalesce(ozon_status, 'new')
    where id = ${parcelId}
  `;
}

/** بون توصيل واحد لكل إرسالية: إنشاء ← إضافة الطرود ← حفظ. كل خطوة تُحفظ فلا تُعاد. */
async function ensureDeliveryNote(shipment: Shipment, client: OzonClient): Promise<void> {
  let ref = shipment.deliveryNoteRef;
  if (!ref) {
    const t0 = Date.now();
    const r = await client.addDeliveryNote();
    await log(client.mode, "add-delivery-note", shipment.id, null, r.httpStatus, r.kind, t0, r.kind === "ok" ? `بون ${r.value.ref}` : r.message);
    if (r.kind !== "ok") return;
    ref = r.value.ref;
    await sql`update public.ozon_shipments set delivery_note_ref = ${ref} where id = ${shipment.id} and delivery_note_ref is null`;
  }
  const [state] = await sql<{ added: Date | null; saved: Date | null }[]>`
    select dn_parcels_added_at as added, dn_saved_at as saved from public.ozon_shipments where id = ${shipment.id}
  `;
  if (!state.added) {
    const t0 = Date.now();
    const codes = shipment.parcels.map((p) => p.trackingNumber);
    const r = await client.addParcelsToDeliveryNote(ref, codes);
    await log(client.mode, "add-parcel-to-delivery-note", shipment.id, null, r.httpStatus, r.kind, t0, r.kind === "ok" ? `${codes.length} طرود` : r.message);
    if (r.kind !== "ok") return;
    await sql`update public.ozon_shipments set dn_parcels_added_at = now() where id = ${shipment.id}`;
  }
  if (!state.saved) {
    const t0 = Date.now();
    const r = await client.saveDeliveryNote(ref);
    await log(client.mode, "save-delivery-note", shipment.id, null, r.httpStatus, r.kind, t0, r.kind === "ok" ? "حُفظ" : r.message);
    if (r.kind !== "ok") return;
    await sql`update public.ozon_shipments set dn_saved_at = now() where id = ${shipment.id}`;
  }
}

/** «إعادة المحاولة» بعد رفض صريح: المرفوضة تعود معلّقة، ثم runShipment. */
export async function retryFailedParcels(shipmentId: number, client: OzonClient): Promise<RunSummary> {
  await sql`
    update public.ozon_parcels p set request_state = 'pending'
    from public.ozon_shipments s
    where p.shipment_id = s.id and s.id = ${shipmentId} and s.status = 'active' and p.request_state = 'failed'
  `;
  return runShipment(shipmentId, client);
}

/**
 * «حذفتُ الطرود من لوحة OzonExpress»: الـAPI لا يعدّل ولا يحذف طرداً، فالحذف
 * هناك يدوي. هنا نُلغي الربط فقط (للتاريخ يبقى كل شيء)، فيُسمح بإنشاء جديد
 * بجيل جديد وأرقام تتبع جديدة.
 */
export async function cancelOzonShipment(shipmentId: number, actor: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  const text = reason.trim();
  if (text.length < 3) return { ok: false, error: "اكتب السبب (مثلاً: مدينة خاطئة، حذفتُها من لوحة OzonExpress)." };
  // كرطونة سُلّمت: الربط يبقى (وإلا صار إلغاء الطلبية وإرجاع مخزونها كاملاً ممكناً).
  const [d] = await sql<{ n: number }[]>`
    select count(*)::int as n from public.ozon_parcels
    where shipment_id = ${shipmentId} and request_state = 'created' and ozon_status = 'delivered'`;
  if (d.n > 0) return { ok: false, error: `لا يمكن إلغاء الربط: الزبون تسلّم ${d.n} كرطونة عند OzonExpress.` };
  const r = await sql`
    update public.ozon_shipments set status = 'cancelled', cancelled_at = now(), cancelled_by = ${actor}, cancel_reason = ${text.slice(0, 300)}
    where id = ${shipmentId} and status = 'active'
  `;
  return r.count === 1 ? { ok: true } : { ok: false, error: "الإرسالية ملغاة أصلاً." };
}

// ───────────────────────── التتبع ─────────────────────────

export type TrackingSummary = { ok: boolean; message: string; counts: Partial<Record<OzonStatusCategory, number>> };

export async function refreshOzonTracking(shipmentId: number, client: OzonClient): Promise<TrackingSummary> {
  const shipment = await getShipment(shipmentId);
  if (!shipment) return { ok: false, message: "الإرسالية غير موجودة.", counts: {} };
  const open = shipment.parcels.filter((p) => p.requestState === "created" && !isFinalOzonStatus(p.ozonStatus));
  if (open.length > 0) {
    const t0 = Date.now();
    const r = await client.tracking(open.map((p) => p.trackingNumber));
    await log(client.mode, "tracking", shipmentId, null, r.httpStatus, r.kind, t0, r.kind === "ok" ? `${Object.keys(r.value).length}/${open.length}` : r.message);
    if (r.kind !== "ok") return { ok: false, message: `تعذّر التحديث: ${r.message}`, counts: countStatuses(shipment) };
    for (const p of open) {
      const entry = r.value[p.trackingNumber];
      if (entry) {
        await sql`
          update public.ozon_parcels set ozon_status = ${mapOzonStatus(entry.statusRaw)}, ozon_status_raw = ${entry.statusRaw},
            ozon_status_at = ${entry.at ? new Date(entry.at) : new Date()}, tracked_at = now()
          where id = ${p.id}
        `;
      } else {
        await sql`update public.ozon_parcels set tracked_at = now() where id = ${p.id}`;
      }
    }
  }
  const after = (await getShipment(shipmentId))!;
  return { ok: true, message: describeDelivery(after), counts: countStatuses(after) };
}

function countStatuses(shipment: Shipment): Partial<Record<OzonStatusCategory, number>> {
  const counts: Partial<Record<OzonStatusCategory, number>> = {};
  for (const p of shipment.parcels) if (p.requestState === "created" && p.ozonStatus) counts[p.ozonStatus] = (counts[p.ozonStatus] ?? 0) + 1;
  return counts;
}

/** «3 من 5 سُلّمت · 1 رفضها الزبون · 1 راجعة» — للتسليم الجزئي. */
export function describeDelivery(shipment: Shipment): string {
  const c = countStatuses(shipment);
  const n = shipment.parcelCount;
  const parts: string[] = [];
  if (c.delivered) parts.push(`${c.delivered} من ${n} سُلّمت`);
  if (c.refused) parts.push(`${c.refused} رفضها الزبون`);
  if (c.returned) parts.push(`${c.returned} راجعة`);
  if (c.problem) parts.push(`${c.problem} تحتاج متابعة`);
  const moving = (c.in_transit ?? 0) + (c.picked_up ?? 0);
  if (moving) parts.push(`${moving} في الطريق`);
  if (c.new) parts.push(`${c.new} لم تُستلم بعد`);
  return parts.join(" · ") || "لا معلومات تتبع بعد.";
}

// ───────────────────────── أدوات ─────────────────────────

function summarize(shipment: Shipment | null, message?: string): RunSummary {
  const parcels = shipment?.parcels ?? [];
  const by = (s: ParcelRequestState) => parcels.filter((p) => p.requestState === s).length;
  const created = by("created");
  const total = parcels.length;
  const failed = by("failed");
  const unknown = by("unknown");
  const pending = by("pending") + by("sending");
  const dnSaved = shipment?.deliveryNoteSaved ?? false;
  const fallback =
    total > 0 && created === total && dnSaved
      ? `أُنشئت ${total} طرود وبون التوصيل جاهز للطباعة.`
      : created === total && total > 0
        ? `أُنشئت ${total} طرود. البون لم يكتمل بعد — اضغط «متابعة».`
        : failed > 0
          ? `رفضت OzonExpress كرطونة: صحّح السبب ثم «إعادة المحاولة»، أو ألغِ الربط وأعد الإنشاء.`
          : unknown > 0
            ? `${unknown} كرطونة بلا جواب من OzonExpress — «متابعة» تتحقق منها أولاً، ولن تُنشئ أي نسخة مكرّرة.`
            : `أُنشئت ${created} من ${total}. اضغط «متابعة» لإكمال الباقي.`;
  return { total, created, pending, unknown, failed, deliveryNote: dnSaved ? "saved" : "pending", message: message ?? fallback };
}

async function log(
  mode: OzonClient["mode"],
  action: string,
  shipmentId: number | null,
  parcelId: number | null,
  httpStatus: number | null,
  outcome: CallResult<unknown>["kind"] | "not_found",
  t0: number,
  summary: string,
) {
  try {
    await sql`
      insert into public.ozon_api_log (mode, action, shipment_id, parcel_id, http_status, outcome, duration_ms, summary)
      values (${mode}, ${action}, ${shipmentId}, ${parcelId}, ${httpStatus},
        ${outcome === "ok" || outcome === "not_found" ? "ok" : outcome}, ${Date.now() - t0}, ${summary.slice(0, 500)})
    `;
  } catch (error) {
    console.error("ozon_api_log", error);
  }
}

class UserError extends Error {}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "23505";
}
