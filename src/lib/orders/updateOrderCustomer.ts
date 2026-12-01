import { sql } from "@/lib/db";
import { cleanPhoneInput, isValidMoroccanPhone } from "@/lib/phone";
import { customerAddressOrNull, displayCustomerAddress } from "@/lib/orders/customerAddress";
import type { CreateOrderFieldError } from "@/lib/orders/types";

/**
 * تعديل بيانات الزبون فطلبية (الاسم، الهاتف، المدينة، العنوان) — 2026-12-01.
 *
 * كيمسّ **غير** هاد الأربعة أعمدة فـ`orders`. لا رقم الطلبية، لا التاريخ، لا
 * المصدر، لا الحالة، لا السطور ولا الأثمنة، لا المخزون، لا التكاليف ولا
 * التسويات (جداول التسويات ما فيهاش بيانات الزبون أصلاً، كتربط بـorder_id).
 * ولا حتى نداء لـMeta: ما كاين هنا لا sendDeferredPurchase لا CAPI.
 *
 * كل صفحة كتعرض الزبون (البون PDF، وصل الزبون، نسخ البون، نسخ معلومات
 * التوصيل، أزرار الاتصال وواتساب) كتقرا من نفس الأعمدة، فكتتحدّث وحدها.
 *
 * السجل: سطر فـ`order_status_history` بنفس الحالة الحالية (بحال «ملاحظة
 * داخلية»)، فيه القيم القديمة والجديدة، شكون عدّل، وإمتى (changed_at).
 */

export type UpdateOrderCustomerInput = {
  orderId: number;
  fullName: string;
  phone: string;
  city: string;
  address: string;
  actor: string;
};

export type UpdateOrderCustomerResult =
  | { ok: true; changed: boolean }
  | { ok: false; errors: CreateOrderFieldError[] };

type Fields = { name: string; phone: string; city: string; address: string | null };

const LABELS: Record<keyof Fields, string> = {
  name: "الاسم",
  phone: "الهاتف",
  city: "المدينة",
  address: "العنوان",
};

export function validateCustomerFields(input: Omit<UpdateOrderCustomerInput, "orderId" | "actor">):
  | { ok: true; fields: Fields }
  | { ok: false; errors: CreateOrderFieldError[] } {
  const errors: CreateOrderFieldError[] = [];
  const name = input.fullName.trim();
  const city = input.city.trim();
  const address = customerAddressOrNull(input.address);
  const phone = cleanPhoneInput(input.phone ?? "");

  if (name.length < 2) errors.push({ field: "fullName", message: "الاسم مطلوب." });
  else if (name.length > 100) errors.push({ field: "fullName", message: "الاسم طويل بزاف (100 حرف كحد أقصى)." });

  if (!phone) errors.push({ field: "phone", message: "رقم الهاتف مطلوب." });
  else if (!isValidMoroccanPhone(phone))
    errors.push({ field: "phone", message: "رقم الهاتف غير صحيح (رقم مغربي: 05 أو 06 أو 07، مثال 0612345678)." });

  if (!city) errors.push({ field: "city", message: "المدينة مطلوبة." });
  else if (city.length > 100) errors.push({ field: "city", message: "اسم المدينة طويل بزاف." });

  if (address && address.length > 300)
    errors.push({ field: "address", message: "العنوان طويل بزاف (300 حرف كحد أقصى)." });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, fields: { name, phone, city, address } };
}

function show(key: keyof Fields, value: string | null): string {
  return key === "address" ? displayCustomerAddress(value) : (value ?? "");
}

export async function updateOrderCustomer(input: UpdateOrderCustomerInput): Promise<UpdateOrderCustomerResult> {
  const validated = validateCustomerFields(input);
  if (!validated.ok) return validated;
  const next = validated.fields;

  return sql.begin(async (trx) => {
    const rows = await trx<
      { status: string; customer_name: string; customer_phone: string; customer_city: string; customer_address: string | null }[]
    >`
      select status, customer_name, customer_phone, customer_city, customer_address
      from public.orders where id = ${input.orderId}
      for update
    `;
    const current = rows[0];
    if (!current) return { ok: false as const, errors: [{ field: "general", message: "الطلبية غير موجودة." }] };

    const before: Fields = {
      name: current.customer_name,
      phone: current.customer_phone,
      city: current.customer_city,
      address: customerAddressOrNull(current.customer_address),
    };
    const changes = (Object.keys(LABELS) as (keyof Fields)[]).filter((key) => before[key] !== next[key]);
    if (changes.length === 0) return { ok: true as const, changed: false };

    await trx`
      update public.orders
      set customer_name = ${next.name},
          customer_phone = ${next.phone},
          customer_city = ${next.city},
          customer_address = ${next.address}
      where id = ${input.orderId}
    `;

    const note =
      "تعديل بيانات الزبون: " +
      changes.map((key) => `${LABELS[key]}: «${show(key, before[key])}» ← «${show(key, next[key])}»`).join(" · ");
    await trx`
      insert into public.order_status_history (order_id, status, note, changed_by)
      values (${input.orderId}, ${current.status}, ${note}, ${input.actor})
    `;
    return { ok: true as const, changed: true };
  });
}
