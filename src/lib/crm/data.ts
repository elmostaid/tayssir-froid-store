import "server-only";
import { cache } from "react";
import { sql } from "@/lib/db";
import { phoneKey } from "@/lib/crm/phoneKey";
import { toCents, type LineFact, type OrderFact, type OrderStatusValue } from "@/lib/crm/facts";
import { parseCrmRules, type CrmRules } from "@/lib/crm/rules";
import type { CustomerProfileRow } from "@/lib/crm/customers";
import type { ContactOutcome, ContactRow } from "@/lib/crm/opportunities";

/**
 * قراءة الوقائع من القاعدة — مرة واحدة لكل طلب صفحة (React cache).
 *
 * نفس تكلفة الشراء التي يستعملها getProfitSummary حرفياً (اختبار المطابقة
 * في __tests__/crmReconciliation.test.ts يفرض ذلك). كل شيء قراءة فقط.
 */

export const loadOrderFacts = cache(async (): Promise<OrderFact[]> => {
  const rows = await sql<
    {
      id: string;
      order_number: string;
      status: OrderStatusValue;
      source: string;
      created_at: Date;
      day: string;
      items_subtotal: string;
      cogs: string | null;
      full_snapshot: boolean | null;
      delivery_fee: string | null;
      carrier_fee: string | null;
      actual_delivery_cost: string | null;
      archived: boolean;
      customer_name: string;
      customer_city: string | null;
      customer_phone: string;
      cancellation_reason: string | null;
    }[]
  >`
    with order_cogs as (
      select
        oi.order_id,
        sum(oi.quantity * coalesce(oi.purchase_price_snapshot, pv.purchase_price_override, p.purchase_price, 0)) as cogs,
        bool_and(oi.purchase_price_snapshot is not null) as full_snapshot
      from public.order_items oi
      left join public.products p on p.id = oi.product_id
      left join public.product_variants pv on pv.id = oi.variant_id
      group by oi.order_id
    ),
    carrier as (
      select order_id, sum(fee_total) as fee
      from public.carrier_order_settlements
      where reverted_at is null
      group by order_id
    )
    select
      o.id, o.order_number, o.status, o.source::text as source, o.created_at,
      to_char(o.created_at at time zone 'Africa/Casablanca', 'YYYY-MM-DD') as day,
      o.items_subtotal, oc.cogs, oc.full_snapshot, o.delivery_fee,
      c.fee as carrier_fee, o.actual_delivery_cost,
      (o.archived_at is not null) as archived,
      o.customer_name, o.customer_city, o.customer_phone, o.cancellation_reason
    from public.orders o
    left join order_cogs oc on oc.order_id = o.id
    left join carrier c on c.order_id = o.id
    order by o.created_at, o.id
  `;
  return rows.map((r) => {
    const carrier = r.carrier_fee !== null ? toCents(r.carrier_fee) : null;
    const manual = r.actual_delivery_cost !== null ? toCents(r.actual_delivery_cost) : null;
    return {
      id: Number(r.id),
      orderNumber: r.order_number,
      status: r.status,
      source: r.source,
      createdAt: new Date(r.created_at).toISOString(),
      day: r.day,
      itemsCents: toCents(r.items_subtotal),
      cogsCents: toCents(r.cogs),
      fullSnapshot: r.full_snapshot ?? true,
      deliveryFeeCents: toCents(r.delivery_fee),
      deliveryCostCents: carrier ?? manual,
      deliveryCostSource: carrier !== null ? "carrier" : manual !== null ? "manual" : null,
      archived: r.archived,
      customerName: r.customer_name ?? "",
      cityRaw: r.customer_city ?? "",
      phoneKey: phoneKey(r.customer_phone),
      phoneRaw: r.customer_phone ?? "",
      cancellationReason: r.cancellation_reason,
    };
  });
});

export const loadLineFacts = cache(async (): Promise<LineFact[]> => {
  const rows = await sql<
    {
      order_id: string;
      product_id: string | null;
      sku: string;
      name: string;
      category_id: string | null;
      category_name: string | null;
      quantity: number;
      line_total: string;
      line_cogs: string;
    }[]
  >`
    select
      oi.order_id, oi.product_id,
      coalesce(p.sku, oi.sku_snapshot) as sku,
      coalesce(p.name_ar, oi.product_name_snapshot) as name,
      p.category_id, c.name_ar as category_name,
      oi.quantity, oi.line_total,
      oi.quantity * coalesce(oi.purchase_price_snapshot, pv.purchase_price_override, p.purchase_price, 0) as line_cogs
    from public.order_items oi
    left join public.products p on p.id = oi.product_id
    left join public.product_variants pv on pv.id = oi.variant_id
    left join public.categories c on c.id = p.category_id
  `;
  return rows.map((r) => ({
    orderId: Number(r.order_id),
    productId: r.product_id === null ? null : Number(r.product_id),
    sku: r.sku ?? "",
    name: r.name ?? "",
    categoryId: r.category_id === null ? null : Number(r.category_id),
    categoryName: r.category_name ?? "بلا قسم",
    quantity: Number(r.quantity),
    salesCents: toCents(r.line_total),
    cogsCents: toCents(r.line_cogs),
  }));
});

export const loadCustomerProfiles = cache(async (): Promise<CustomerProfileRow[]> => {
  const rows = await sql<
    {
      phone_key: string;
      customer_type: string;
      vip_override: boolean | null;
      notes: string | null;
      do_not_contact: boolean;
      updated_by: string;
      updated_at: Date;
    }[]
  >`
    select phone_key, customer_type, vip_override, notes, do_not_contact, updated_by, updated_at
    from public.customer_profiles
  `;
  return rows.map((r) => ({
    phoneKey: r.phone_key,
    customerType: r.customer_type,
    vipOverride: r.vip_override,
    notes: r.notes,
    doNotContact: r.do_not_contact,
    updatedBy: r.updated_by,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
});

function mapContact(r: {
  id: string;
  phone_key: string;
  kind: ContactRow["kind"];
  channel: ContactRow["channel"];
  outcome: string | null;
  note: string | null;
  next_follow_up_on: string | null;
  related_order_id: string | null;
  created_by: string;
  created_at: Date;
  day: string;
}): ContactRow {
  return {
    id: Number(r.id),
    phoneKey: r.phone_key,
    kind: r.kind,
    channel: r.channel,
    outcome: r.outcome as ContactOutcome | null,
    note: r.note,
    nextFollowUpOn: r.next_follow_up_on,
    relatedOrderId: r.related_order_id === null ? null : Number(r.related_order_id),
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
    day: r.day,
  };
}

export const loadContacts = cache(async (key?: string): Promise<ContactRow[]> => {
  const rows = await sql<Parameters<typeof mapContact>[0][]>`
    select id, phone_key, kind, channel, outcome, note,
      to_char(next_follow_up_on, 'YYYY-MM-DD') as next_follow_up_on,
      related_order_id, created_by, created_at,
      to_char(created_at at time zone 'Africa/Casablanca', 'YYYY-MM-DD') as day
    from public.customer_contacts
    where ${key ?? null}::text is null or phone_key = ${key ?? null}
    order by created_at desc, id desc
  `;
  return rows.map(mapContact);
});

export const loadCrmRules = cache(async (): Promise<CrmRules> => {
  const rows = await sql<{ value: unknown }[]>`select value from public.settings where key = 'crm_rules'`;
  return parseCrmRules(rows[0]?.value);
});

export const loadPlaceAliases = cache(
  async (): Promise<Map<string, { status: "confirmed" | "unknown"; placeCode: string | null; decidedBy: string; decidedAt: string }>> => {
    const rows = await sql<
      { raw_key: string; status: "confirmed" | "unknown"; place_code: string | null; decided_by: string; decided_at: Date }[]
    >`select raw_key, status, place_code, decided_by, decided_at from public.place_aliases`;
    return new Map(
      rows.map((r) => [
        r.raw_key,
        { status: r.status, placeCode: r.place_code, decidedBy: r.decided_by, decidedAt: new Date(r.decided_at).toISOString() },
      ])
    );
  }
);
