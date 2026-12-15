"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { parseDeliveryCostInput } from "@/lib/orders/deliveryCost";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { ORDER_STATUSES, type OrderStatus } from "@/lib/queries/adminOrders";
import {
  RESTOCKING_STATUSES,
  SALE_CONFIRMED_STATUSES,
  CANCELLATION_REASONS,
  CANCELLATION_REASON_REQUIRING_NOTE,
  type CancellationReason,
} from "@/lib/orders/orderStatus";
import { sendDeferredPurchase } from "@/lib/pixel/sendDeferredPurchase";
import { revalidateCatalog } from "@/lib/queries/catalogCache";
import { restockOrderInTrx } from "@/lib/orders/restockOrder";
import { previewBulkOrders, runBulkOrders } from "@/lib/orders/bulkOrders";
import {
  BULK_ACTIONS,
  BULK_MAX_SELECTION,
  type BulkAction,
  type BulkPreview,
  type BulkRequest,
  type BulkRunResult,
} from "@/lib/orders/bulkOrders.shared";
import { createManualOrder } from "@/lib/orders/createManualOrder";
import { convertWhatsappLeadToOrder } from "@/lib/orders/convertWhatsappLead";
import { updateOrderLines } from "@/lib/orders/updateOrderLines";
import { updateOrderCustomer } from "@/lib/orders/updateOrderCustomer";
import { updateOrderBonNote } from "@/lib/orders/updateOrderBonNote";
import { isManualOrderSource } from "@/lib/orders/orderSource";
import type { LineRequest } from "@/lib/orders/resolveLines";
import type { CreateOrderFieldError } from "@/lib/orders/types";
import { diagnoseOrderLines } from "@/lib/orders/lineIssues";
import type { LineIssue } from "@/lib/orders/lineIssueTypes";
import { resolveProductImageUrls } from "@/lib/storage/resolveProductImageUrl";
import {
  searchProductsForOrder,
  type ProductSearchResult,
} from "@/lib/queries/adminProductSearch";
import {
  buildOrderDraft,
  parseOrderJson,
  type ImportIssue,
  type ImportedOrderDraft,
} from "@/lib/orders/importOrder";

export type OrderActionState = { error: string | null };

/**
 * يقرأ سبب الإلغاء من النموذج ويتحقّق منه.
 *
 * السبب إلزامي على كل إلغاء: بدونه لا يُجاب سؤال "لماذا نخسر الطلبات"
 * بأرقام، وهو السؤال الذي أوجب هذا العمود. و`other` وحده يُلزَم بملاحظة —
 * سبب "آخر" بلا شرح لا يُجيب شيئاً. القاعدة تفرض الأمرين كذلك
 * (`orders_cancellation_reason_values`، `orders_cancellation_other_needs_note`)
 * فلا تمرّ قيمة فاسدة لو تغيّرت الواجهة.
 */
function readCancellationReason(
  formData: FormData,
  note: string | null
): { reason: CancellationReason } | { error: string } {
  const raw = String(formData.get("cancellationReason") ?? "").trim();
  if (!raw) return { error: "اختر سبب الإلغاء." };
  if (!(CANCELLATION_REASONS as readonly string[]).includes(raw)) {
    return { error: "سبب الإلغاء غير معروف." };
  }
  const reason = raw as CancellationReason;
  if (reason === CANCELLATION_REASON_REQUIRING_NOTE) {
    if (!note || note.trim().length < 3) {
      return { error: "«سبب آخر» يحتاج ملاحظة توضّحه." };
    }
  }
  return { reason };
}


export async function updateOrderStatus(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };

  const orderId = Number(formData.get("orderId"));
  const status = String(formData.get("status") ?? "");
  const note = String(formData.get("note") ?? "").trim() || null;

  if (!orderId || !ORDER_STATUSES.includes(status as OrderStatus)) {
    return { error: "بيانات غير صالحة." };
  }

  if (RESTOCKING_STATUSES.includes(status as OrderStatus)) {
    const parsed = readCancellationReason(formData, note);
    if ("error" in parsed) return { error: parsed.error };
    return restockOrderInternal(
      orderId,
      admin.email,
      note,
      status as "cancelled" | "returned",
      parsed.reason
    );
  }

  // `confirmed_at` يُثبَّت عند **أول** وصول إلى حالة تعني أن البيعة تمّت،
  // ولا يُكتب فوقه بعدها: طلبٌ رجع إلى confirmed بعد تصحيح حالة لم يُبَع
  // مرتين، و`coalesce` تحفظ اللحظة الأولى. وهذا العمود هو `event_time`
  // لحدث الشراء، فانحرافه يعني إسناداً في وقت لم يقع فيه شيء.
  const isSaleConfirmed = SALE_CONFIRMED_STATUSES.includes(status as OrderStatus);

  await sql.begin(async (trx) => {
    if (isSaleConfirmed) {
      await trx`
        update public.orders
        set status = ${status}, confirmed_at = coalesce(confirmed_at, now())
        where id = ${orderId}
      `;
    } else {
      await trx`update public.orders set status = ${status} where id = ${orderId}`;
    }
    await trx`
      insert into public.order_status_history (order_id, status, note, changed_by)
      values (${orderId}, ${status}, ${note}, ${admin.email})
    `;
  });

  // حدث الشراء **بعد** تثبيت المعاملة لا داخلها: نداء شبكة إلى Meta داخل
  // معاملةٍ يعني أن تعثُّر القياس يُلغي تغيير حالة حقيقياً. والدالة نفسها
  // تحمل الحارس (`meta_purchase_sent_at`) ولا ترمي أبداً، فاستدعاؤها على
  // كل انتقال آمن: تخرج صامتةً إن لم تكن البيعة قد تمّت أو كانت أُرسلت.
  if (isSaleConfirmed) {
    void sendDeferredPurchase(orderId);
  }

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  return { error: null };
}

/**
 * إعادة إرسال بيعةٍ مؤكَّدة تعثّر تسليمها إلى Meta.
 *
 * موجود لأن الحرس يُستهلك قبل النداء: فشل الشبكة يُحرّر الحجز تلقائياً
 * ليُعاد على أول تغيير حالة لاحق — لكن طلباً وصل `delivered` ولن يلمسه أحد
 * بعدها كان سيبقى بلا بيعة إلى الأبد. هذا الزرّ هو المحاولة اليدوية.
 *
 * وهو آمن للتكرار: `event_id` حتمي (`purchase:<id>`) فأي وصول مزدوج
 * تُسقطه Meta نفسها. ولذلك يُصفَّر عدّاد المحاولات هنا: من يضغط الزرّ قد
 * أصلح العطب، فلا معنى لأن يمنعه سقفٌ كان يحمي من المطاردة الآلية.
 */
export async function retryDeferredPurchase(orderId: number): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  // إجراء قياس يمسّ ما تراه Meta — لصاحب الحساب، لا لكل من يُحدِّث الحالات.
  if (!isOwnerAdmin(admin)) {
    return { error: "إعادة إرسال البيعة مقصورة على صاحب الحساب (Admin)." };
  }
  if (!Number.isInteger(orderId) || orderId <= 0) return { error: "بيانات غير صالحة." };

  await sql`
    update public.orders
    set meta_purchase_sent_at = null, meta_purchase_attempts = 0
    where id = ${orderId} and meta_purchase_accepted_at is null
  `;

  const outcome = await sendDeferredPurchase(orderId);
  revalidatePath(`/admin/orders/${orderId}`);

  if (outcome.sent) return { error: null };
  if (outcome.reason === "already_sent") return { error: null };

  const why: Record<string, string> = {
    no_consent: "لا موافقة مسجَّلة من الزبون على مشاركة بياناته مع Meta — لا يُرسَل شيء.",
    offline_disabled:
      "مبيعات خارج الموقع لا تُرسَل إلى Meta بعد (META_OFFLINE_PURCHASES_ENABLED مُطفأ حتى إذن CNDP).",
    unknown_channel: "قناة الطلب غير معروفة — لا نخمّن قناة لـMeta.",
    too_old: "البيعة تأكّدت قبل أكثر من سبعة أيام — Meta لا تقبلها، ولا نرسل بأثر رجعي.",
    not_a_sale: "الطلب ليس في حالة بيعة مؤكَّدة.",
    nothing_to_send: "لا سطر محجوز في هذا الطلب.",
    order_not_found: "الطلب غير موجود.",
    attempts_exhausted: "استُنفدت المحاولات.",
    delivery_failed: `لم تقبل Meta الحدث: ${outcome.error ?? "سبب غير معروف"}`,
  };
  return { error: why[outcome.reason] ?? "تعذّرت إعادة الإرسال." };
}

// مصاريف التوصيل قابلة للتعديل يدوياً من الإدارة (تُحدَّد بعد تجهيز الطلب
// الفعلي)، والمجموع النهائي (المبلغ المطلوب عند الاستلام) يُعاد حسابه فوراً
// = مجموع المنتجات + مصاريف التوصيل.
export async function updateDeliveryFee(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  // مصاريف التوصيل حقل مالي — مقصور على Owner/Admin، ليس ضمن صلاحيات Staff.
  if (!isOwnerAdmin(admin)) {
    return { error: "تعديل مصاريف التوصيل مقصور على صاحب الحساب (Admin)." };
  }

  const orderId = Number(formData.get("orderId"));
  const feeRaw = String(formData.get("deliveryFee") ?? "").trim();
  const fee = Number(feeRaw);

  if (!orderId || feeRaw === "" || !Number.isFinite(fee) || fee < 0) {
    return { error: "قيمة مصاريف التوصيل غير صالحة." };
  }

  await sql`
    update public.orders
    set delivery_fee = ${fee}, final_total = items_subtotal + ${fee}
    where id = ${orderId}
  `;

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  return { error: null };
}

/**
 * تسجيل ما دفعناه فعلاً لشركة التوصيل.
 *
 * إجراء مستقلّ عن updateDeliveryFee عمداً، رغم أن الحقلين متجاوران في
 * الشاشة. ذاك يمسّ ما يدفعه الزبون فيُعيد حساب `final_total` (المبلغ
 * المُطالَب به عند الاستلام)؛ هذا مصروف داخلي لا يراه الزبون ولا يجوز أن
 * يحرّك ما يدفعه بدرهم واحد. دمجهما في نموذج واحد كان سيجعل تصحيح تكلفة
 * جاءت متأخرة من شركة التوصيل يُغيّر فاتورة زبون سُلِّم طلبه منذ أسبوع.
 *
 * والخانة الفارغة تمسح القيمة وتعيدها إلى NULL («غير مسجَّلة»). هذا
 * مقصود: الموظف الذي كتب 450 بدل 45 يحتاج تراجعاً، وإجباره على كتابة صفر
 * كان سيحوّل غلطة مطبعية إلى ادّعاء بأن التوصيل مجاني.
 */
export async function updateActualDeliveryCost(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  // نفس حاجز updateDeliveryFee: حقل مالي، خارج صلاحيات Staff.
  if (!isOwnerAdmin(admin)) {
    return { error: "تسجيل تكلفة التوصيل مقصور على صاحب الحساب (Admin)." };
  }

  const orderId = Number(formData.get("orderId"));
  if (!orderId) return { error: "الطلب غير موجود." };

  const parsed = parseDeliveryCostInput(String(formData.get("actualDeliveryCost") ?? ""));
  if (!parsed.ok) return { error: parsed.message };

  await sql`
    update public.orders
    set actual_delivery_cost = ${parsed.value}
    where id = ${orderId}
  `;

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/reports");
  return { error: null };
}

export async function addOrderNote(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };

  const orderId = Number(formData.get("orderId"));
  const note = String(formData.get("note") ?? "").trim();
  if (!orderId || !note) return { error: "الملاحظة فارغة." };

  const [current] = await sql<{ status: string }[]>`
    select status from public.orders where id = ${orderId}
  `;
  if (!current) return { error: "الطلب غير موجود." };

  await sql`
    insert into public.order_status_history (order_id, status, note, changed_by)
    values (${orderId}, ${current.status}, ${note}, ${admin.email})
  `;

  revalidatePath(`/admin/orders/${orderId}`);
  return { error: null };
}

export async function cancelOrderAction(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };

  const orderId = Number(formData.get("orderId"));
  const note = String(formData.get("note") ?? "").trim() || null;
  if (!orderId) return { error: "بيانات غير صالحة." };

  const parsed = readCancellationReason(formData, note);
  if ("error" in parsed) return { error: parsed.error };

  return restockOrderInternal(orderId, admin.email, note, "cancelled", parsed.reason);
}

async function restockOrderInternal(
  orderId: number,
  adminEmail: string,
  note: string | null,
  targetStatus: "cancelled" | "returned",
  reason: CancellationReason | null
): Promise<OrderActionState> {
  try {
    await sql.begin(async (trx) => {
      await restockOrderInTrx(trx, orderId, adminEmail, note, targetStatus, reason);
    });
  } catch (error) {
    if (error instanceof Error && error.message === "ALREADY_RESTOCKED") {
      return {
        error:
          targetStatus === "cancelled"
            ? "هذا الطلب مُلغى أو راجع مسبقاً — لا يمكن إلغاؤه مرة أخرى."
            : "هذا الطلب مُلغى أو راجع مسبقاً — لا يمكن تسجيله كراجع مرة أخرى.",
      };
    }
    if (error instanceof Error && error.message === "ORDER_NOT_FOUND") {
      return { error: "الطلب غير موجود." };
    }
    console.error("restockOrderInternal: خطأ غير متوقع", error);
    return { error: "تعذّر تنفيذ الإجراء حالياً بسبب مشكلة تقنية." };
  }

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  // الإلغاء/الإرجاع يُعيد الكميات إلى المخزون فعلياً، فيتغيّر ما يراه الزبون
  // (منتج نفد يعود متوفراً). بدون هذا يبقى معروضاً كنافد حتى تنتهي المهلة
  // الاحتياطية.
  revalidateCatalog();
  return { error: null };
}

export type DeleteOrderResult =
  | { error: null; orderNumber: string }
  | { error: string };

/**
 * الحذف النهائي معطَّل (2026-12-12، قرار صاحب المشروع): التاريخ التجاري
 * الكامل يُحفظ — الطلبيات لا تُمحى من القاعدة أبداً. البديل اليومي هو
 * الإلغاء (يُرجع المخزون ويحفظ السبب) ثم الأرشفة (تُخفي من القائمة فقط).
 *
 * الدالة تبقى بنفس التوقيع حتى لا ينكسر أي نداء قديم، لكنها ترفض دائماً
 * ولا تلمس القاعدة. سجل `order_deletions` يبقى كما هو للحذوفات السابقة.
 */
export async function deleteOrder(orderId: number, reason: string): Promise<DeleteOrderResult> {
  void orderId;
  void reason;
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  return {
    error: "الحذف النهائي للطلبيات معطَّل للحفاظ على التاريخ التجاري. ألغِ الطلبية ثم أرشفها بدلاً من ذلك.",
  };
}

// ───────────────────── الطلبات اليدوية وتعديل الطلبات ─────────────────────

export type OrderEditState = {
  error: string | null;
  fieldErrors?: CreateOrderFieldError[];
  /** سطور حُفظت بلا حجز مخزون — الطلب صار «يحتاج مراجعة» بسببها. */
  outOfStock?: { name: string; quantity: number }[];
};

/**
 * حارس واحد لكل ما يمسّ المال أو المخزون.
 *
 * Staff يرى الطلبات ويحرّك حالاتها، لكنه لا يُنشئ بيعاً ولا يغيّر ثمناً ولا
 * كميةً — تلك صلاحية Owner/Admin وحدها، كما هي مصاريف التوصيل والتقارير
 * أصلاً. الفحص هنا في الخادم لا في الواجهة: إخفاء زرّ ليس حماية.
 */
/**
 * رسالة الانقطاع المؤقت (قاعدة البيانات أو الشبكة). إجراءات صفحة الطلب
 * اليدوي **تُرجعها ولا ترمي**: الرمي من إجراء خادم يصعد في المتصفح إلى حدّ
 * الخطأ فتسقط الصفحة كلها («This page couldn't load») وتضيع بيانات الطلبية
 * المُدخلة. والإعادة آمنة: مفتاح المحاولة يمنع أي تكرار.
 */
const TRANSIENT_ERROR_MESSAGE =
  "انقطع الاتصال بقاعدة البيانات مؤقتاً. المعلومات اللي دخلتي باقية — عاود المحاولة بعد لحظة (ما غاديش تتسجل الطلبية جوج مرات).";

async function requireOwner(): Promise<{ email: string } | { error: string }> {
  let admin;
  try {
    admin = await getAdminUser();
  } catch (error) {
    // getAdminUser يقرأ admin_profiles من القاعدة — مهلة اتصال هنا ليست «غير مصرَّح».
    console.error("requireOwner: تعذّر التحقق من الحساب", error);
    return { error: TRANSIENT_ERROR_MESSAGE };
  }
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  if (!isOwnerAdmin(admin)) {
    return { error: "إنشاء الطلبات وتعديل محتواها مقصور على صاحب الحساب (Admin)." };
  }
  return { email: admin.email };
}

/** يقرأ سطور المنتجات من الحقول المتكرّرة في النموذج. */
function readLines(formData: FormData): LineRequest[] {
  const productIds = formData.getAll("productId");
  const quantities = formData.getAll("quantity");
  const prices = formData.getAll("unitPrice");

  const lines: LineRequest[] = [];
  for (let i = 0; i < productIds.length; i += 1) {
    const productId = Number(productIds[i]);
    const quantity = Number(quantities[i]);
    if (!Number.isInteger(productId) || productId <= 0) continue;
    if (!Number.isInteger(quantity) || quantity <= 0) continue;

    const rawPrice = String(prices[i] ?? "").trim();
    lines.push({
      productId,
      variantId: null,
      quantity,
      unitPriceOverride: rawPrice === "" ? null : Number(rawPrice),
    });
  }
  return lines;
}

export async function createManualOrderAction(
  _prevState: OrderEditState,
  formData: FormData
): Promise<OrderEditState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };

  const source = String(formData.get("source") ?? "");
  if (!isManualOrderSource(source)) return { error: "اختر مصدر الطلب." };

  const feeRaw = String(formData.get("deliveryFee") ?? "").trim();
  const deliveryFee = feeRaw === "" ? 0 : Number(feeRaw);

  // نفس القارئ المستعمل في تعديل الطلب، فلا ينحرف قبول الإنشاء عن التعديل.
  const parsedCost = parseDeliveryCostInput(String(formData.get("actualDeliveryCost") ?? ""));
  if (!parsedCost.ok) return { error: parsedCost.message };

  let result: Awaited<ReturnType<typeof createManualOrder>>;
  try {
    result = await createManualOrder({
      customer: {
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        city: String(formData.get("city") ?? ""),
        address: String(formData.get("address") ?? ""),
        notes: String(formData.get("notes") ?? "") || null,
      },
      source,
      deliveryFee,
      actualDeliveryCost: parsedCost.value,
      createdByEmail: auth.email,
      items: readLines(formData),
      acknowledgeBelowCost: formData.get("acknowledgeBelowCost") === "on",
      origin: { reference: String(formData.get("originReference") ?? "") || null },
      adConsentDeclared: formData.get("adConsentDeclared") === "on",
      // نفس المفتاح مع كل إعادة إرسال من نفس النموذج — راجع createManualOrder.
      idempotencyKey: String(formData.get("idempotencyKey") ?? "") || null,
    });
  } catch (error) {
    // createManualOrder يلتقط أخطاء المعاملة نفسها، لكن البحث المسبق بمفتاح
    // المحاولة يقع قبلها وقد يرمي عند مهلة اتصال. الإعادة بنفس المفتاح آمنة.
    console.error("createManualOrderAction: خطأ اتصال", error);
    return { error: TRANSIENT_ERROR_MESSAGE };
  }

  if (!result.ok) {
    return { error: result.errors[0]?.message ?? "تعذّر حفظ الطلب.", fieldErrors: await withIssueImages(result.errors) };
  }

  // المخزون تغيّر فعلاً، فصفحات الكتالوج العامة يجب أن تعكسه.
  revalidateCatalog();
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  redirect(`/admin/orders/${result.orderId}`);
}

/**
 * تحويل whatsapp_lead إلى طلب حقيقي (TF-2026-XXXX)، عبر createManualOrder
 * نفسه (المصدر يُحسم هنا حصراً كـ'whatsapp'، بلا اعتماد على أي قيمة يرسلها
 * النموذج). الحماية الحقيقية من تحويل مزدوج (ضغطتان متزامنتان) في
 * convertWhatsappLeadToOrder نفسه — تحديث SQL ذرّي واحد، لا هنا.
 */
export async function convertWhatsappLeadAction(
  _prevState: OrderEditState,
  formData: FormData
): Promise<OrderEditState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };

  const leadId = Number(formData.get("leadId"));
  if (!Number.isInteger(leadId) || leadId <= 0) return { error: "الطلب غير صالح." };

  const feeRaw = String(formData.get("deliveryFee") ?? "").trim();
  const deliveryFee = feeRaw === "" ? 0 : Number(feeRaw);

  const parsedCost = parseDeliveryCostInput(String(formData.get("actualDeliveryCost") ?? ""));
  if (!parsedCost.ok) return { error: parsedCost.message };

  let result: Awaited<ReturnType<typeof convertWhatsappLeadToOrder>>;
  try {
    result = await convertWhatsappLeadToOrder({
      leadId,
      customer: {
        fullName: String(formData.get("fullName") ?? ""),
        phone: String(formData.get("phone") ?? ""),
        city: String(formData.get("city") ?? ""),
        address: String(formData.get("address") ?? ""),
        notes: String(formData.get("notes") ?? "") || null,
      },
      deliveryFee,
      actualDeliveryCost: parsedCost.value,
      createdByEmail: auth.email,
      items: readLines(formData),
      acknowledgeBelowCost: formData.get("acknowledgeBelowCost") === "on",
      adConsentDeclared: formData.get("adConsentDeclared") === "on",
    });
  } catch (error) {
    console.error("convertWhatsappLeadAction: خطأ اتصال", error);
    return { error: TRANSIENT_ERROR_MESSAGE };
  }

  if (!result.ok) {
    return { error: result.errors[0]?.message ?? "تعذّر تحويل الطلب.", fieldErrors: await withIssueImages(result.errors) };
  }

  revalidateCatalog();
  revalidatePath("/admin/orders");
  revalidatePath("/admin/orders/whatsapp");
  revalidatePath("/admin");
  redirect(`/admin/orders/${result.orderId}`);
}

export async function updateOrderLinesAction(
  _prevState: OrderEditState,
  formData: FormData
): Promise<OrderEditState> {
  const auth = await requireOwner();
  if ("error" in auth) return { error: auth.error };

  const orderId = Number(formData.get("orderId"));
  if (!Number.isInteger(orderId) || orderId <= 0) return { error: "الطلب غير صالح." };

  const feeRaw = String(formData.get("deliveryFee") ?? "").trim();

  const result = await updateOrderLines({
    orderId,
    items: readLines(formData),
    deliveryFee: feeRaw === "" ? null : Number(feeRaw),
    changedByEmail: auth.email,
    acknowledgeBelowCost: formData.get("acknowledgeBelowCost") === "on",
  });

  if (!result.ok) {
    return { error: result.errors[0]?.message ?? "تعذّر حفظ التعديل.", fieldErrors: await withIssueImages(result.errors) };
  }

  revalidateCatalog();
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/reports");
  return { error: null, outOfStock: result.outOfStock };
}

/**
 * بحث المنتجات لنموذج الطلب اليدوي. خلف نفس بوابة Owner/Admin لأن نتيجته
 * تحمل ثمن الشراء السرّي.
 */
/** يحلّ رابط صورة كل منتج مشخَّص، فتُعرض بطاقته كما هي في البون. */
async function withIssueImages(errors: CreateOrderFieldError[]): Promise<CreateOrderFieldError[]> {
  const paths = errors.flatMap((e) => (e.issue?.imagePath ? [e.issue.imagePath] : []));
  if (paths.length === 0) return errors;
  const urls = await resolveProductImageUrls(paths).catch(() => ({} as Record<string, string>));
  return errors.map((e) =>
    e.issue ? { ...e, issue: { ...e.issue, imageUrl: e.issue.imagePath ? urls[e.issue.imagePath] ?? null : null } } : e
  );
}

/**
 * إعادة التحقق من سطور الطلب دون حفظ — قراءة فقط، لا طلب ولا مخزون.
 *
 * يستدعيها محرّر السطور تلقائياً بعد كل تعديل، فتظهر المشكلة (منتج غير
 * منشور، تصنيف معطَّل، مخزون ناقص…) قبل الضغط على الحفظ، وتختفي فور حلّها.
 * نفس تشخيص الحفظ حرفياً (diagnoseOrderLines)، فلا يقول الفحص «سليم» ثم
 * يرفض الحفظ.
 */
export async function checkOrderLinesAction(
  items: { productId: number; quantity: number; reservedQuantity?: number }[],
  mode: "create" | "edit"
): Promise<{ ok: true; issues: LineIssue[] } | { ok: false; error: string }> {
  const auth = await requireOwner();
  if ("error" in auth) return { ok: false, error: auth.error };
  if (!Array.isArray(items) || items.length > 200) return { ok: false, error: "سطور غير صالحة." };
  const valid = items.filter((i) => Number.isInteger(i?.productId) && i.productId > 0);
  const lines: LineRequest[] = valid.map((i) => ({ productId: i.productId, variantId: null, quantity: Number(i.quantity) }));
  // في التعديل: ما يحجزه الطلب أصلاً يُحسب ضمن المتاح (للمنتج «المسودة»).
  // هذا الفحص استشاري؛ الحفظ يعيد حساب المحجوز من القاعدة نفسها.
  const reservedByKey = new Map<string, number>();
  if (mode === "edit") {
    for (const i of valid) {
      const reserved = Math.max(0, Math.floor(Number(i.reservedQuantity) || 0));
      if (reserved > 0) reservedByKey.set(`${i.productId}:base`, (reservedByKey.get(`${i.productId}:base`) ?? 0) + reserved);
    }
  }
  try {
    const issues = await diagnoseOrderLines(lines, { checkStock: mode === "create", reservedByKey });
    const withImages = await withIssueImages(issues.map((issue) => ({ field: "", message: "", issue })));
    return { ok: true, issues: withImages.flatMap((e) => (e.issue ? [e.issue] : [])) };
  } catch (error) {
    console.error("checkOrderLinesAction: تعذّر التحقق", error);
    return { ok: false, error: "تعذّر التحقق الآن (اتصال قاعدة البيانات)." };
  }
}

export async function searchProductsAction(
  term: string
): Promise<{ ok: true; results: ProductSearchResult[] } | { ok: false; error: string }> {
  const auth = await requireOwner();
  if ("error" in auth) return { ok: false, error: auth.error };
  try {
    return { ok: true, results: await searchProductsForOrder(term) };
  } catch (error) {
    console.error("searchProductsAction: تعذّر البحث", error);
    return {
      ok: false,
      error: "تعذّر البحث الآن (اتصال قاعدة البيانات). المنتجات المضافة باقية — عاود المحاولة.",
    };
  }
}

/**
 * قراءة بون واتساب وتحويله إلى مسودّة معروضة. **لا تُنشئ طلباً ولا تلمس
 * المخزون** — كل ما تفعله قراءة ومطابقة. الإنشاء يبقى في
 * createManualOrderAction وحده، بعد أن يراجع الإنسان ويضغط التأكيد.
 *
 * خلف نفس بوابة Owner/Admin كبقية هذه الإجراءات: النتيجة تحمل ثمن الشراء.
 */
export async function importOrderDraftAction(
  rawJson: string
): Promise<
  | { ok: true; draft: ImportedOrderDraft; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[] }
> {
  const auth = await requireOwner();
  if ("error" in auth) return { ok: false, errors: [{ field: "auth", message: auth.error }] };

  const parsed = parseOrderJson(rawJson);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };

  try {
    return await buildOrderDraft(parsed.value);
  } catch (error) {
    console.error("importOrderDraftAction: تعذّرت المطابقة", error);
    return { ok: false, errors: [{ field: "network", message: TRANSIENT_ERROR_MESSAGE }] };
  }
}

/**
 * عدد الكرطونات — اختياري، يُعرف فقط بعد التغليف ولا يمنع إنشاء الطلب.
 *
 * فائدته في تسويات التوصيل: بدونه، مجموع مبالغ الكرطونات وحده هو الدليل على
 * اكتمال الطلب (ثقة «متوسطة»، فقد تبقى كرطونة بلا تحصيل لم تصل). وبه تصير
 * المطابقة «عالية» حين يصل العدد كاملاً بالمبلغ الكامل.
 *
 * متاح للخدامة أيضاً: من يغلّف هو من يعرف العدد، وليس حقلاً مالياً. الخانة
 * الفارغة تعيده «غير مسجَّل» (NULL) لا صفراً.
 */
export async function updateCartonCount(
  _prevState: OrderActionState,
  formData: FormData
): Promise<OrderActionState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };

  const orderId = Number(formData.get("orderId"));
  if (!orderId) return { error: "الطلب غير موجود." };

  const raw = String(formData.get("cartonCount") ?? "").trim();
  const count = raw === "" ? null : Number(raw);
  if (count !== null && (!Number.isInteger(count) || count < 1 || count > 200)) {
    return { error: "عدد الكرطونات خاصو يكون رقم صحيح بين 1 و200، ولا خليه فارغ." };
  }

  await sql`update public.orders set carton_count = ${count} where id = ${orderId}`;

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/settlements");
  return { error: null };
}

export type OrderCustomerState = {
  error: string | null;
  fieldErrors: Record<string, string>;
  /** يزيد مع كل حفظ ناجح — الواجهة كتسدّ النموذج ملي كيتبدل. */
  savedAt: number | null;
};

/**
 * «تعديل بيانات الزبون» من صفحة الطلبية: الاسم والهاتف والمدينة والعنوان فقط.
 * انظر lib/orders/updateOrderCustomer.ts — لا حالة، لا سطور، لا مخزون، لا Meta.
 * متاح لكل مستعمل فلوحة الإدارة (بحال الملاحظة الداخلية): السجل كيكتب شكون عدّل.
 */
export async function updateOrderCustomerAction(
  _prevState: OrderCustomerState,
  formData: FormData
): Promise<OrderCustomerState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء.", fieldErrors: {}, savedAt: null };

  const orderId = Number(formData.get("orderId"));
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return { error: "الطلب غير موجود.", fieldErrors: {}, savedAt: null };
  }

  let result: Awaited<ReturnType<typeof updateOrderCustomer>>;
  try {
    result = await updateOrderCustomer({
      orderId,
      fullName: String(formData.get("fullName") ?? ""),
      phone: String(formData.get("phone") ?? ""),
      city: String(formData.get("city") ?? ""),
      address: String(formData.get("address") ?? ""),
      actor: admin.email,
    });
  } catch (error) {
    console.error("updateOrderCustomerAction", error);
    return { error: "تعذّر الحفظ. عاود المحاولة.", fieldErrors: {}, savedAt: null };
  }

  if (!result.ok) {
    const fieldErrors = Object.fromEntries(result.errors.map((e) => [e.field, e.message]));
    return { error: fieldErrors.general ?? null, fieldErrors, savedAt: null };
  }

  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/orders");
  revalidatePath("/admin/customers");
  return { error: null, fieldErrors: {}, savedAt: Date.now() };
}

export type BonNoteState = { error: string | null; savedAt: number | null };

/**
 * «تعديل ملاحظة البون»: نفس orders.customer_notes اللي كيبان فالبون. إضافة،
 * تعديل ولا حذف (خانة فارغة). انظر lib/orders/updateOrderBonNote.ts — لا حالة،
 * لا سطور، لا مخزون، لا Meta. متاح لكل مستعمل فلوحة الإدارة، والسجل كيكتب شكون.
 */
export async function updateBonNoteAction(_prev: BonNoteState, formData: FormData): Promise<BonNoteState> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء.", savedAt: null };

  const orderId = Number(formData.get("orderId"));
  if (!Number.isInteger(orderId) || orderId <= 0) return { error: "الطلب غير موجود.", savedAt: null };

  let result: Awaited<ReturnType<typeof updateOrderBonNote>>;
  try {
    result = await updateOrderBonNote({ orderId, note: String(formData.get("note") ?? ""), actor: admin.email });
  } catch (error) {
    console.error("updateBonNoteAction", error);
    return { error: "تعذّر الحفظ. عاود المحاولة.", savedAt: null };
  }
  if (!result.ok) return { error: result.error, savedAt: null };

  revalidatePath(`/admin/orders/${orderId}`);
  return { error: null, savedAt: Date.now() };
}


// ── الإدارة الجماعية للطلبيات (2026-12-12) ───────────────────────────────
// مقصورة على صاحب الحساب، والتحقق هنا على الخادم في كل نداء.

async function requireOwnerForBulk(): Promise<{ email: string } | { error: string }> {
  const admin = await getAdminUser();
  if (!admin) return { error: "غير مصرَّح بهذا الإجراء." };
  if (!isOwnerAdmin(admin)) return { error: "الإجراءات الجماعية والأرشفة مقصورة على صاحب الحساب (Admin)." };
  return { email: admin.email };
}

export async function previewBulkOrdersAction(
  orderIds: number[],
  action: BulkAction
): Promise<{ ok: true; preview: BulkPreview } | { ok: false; error: string }> {
  const owner = await requireOwnerForBulk();
  if ("error" in owner) return { ok: false, error: owner.error };
  if (!BULK_ACTIONS.includes(action)) return { ok: false, error: "إجراء غير معروف." };
  if (!Array.isArray(orderIds) || orderIds.length > BULK_MAX_SELECTION) {
    return { ok: false, error: `أقصى عدد في العملية ${BULK_MAX_SELECTION} طلبية.` };
  }
  try {
    return { ok: true, preview: await previewBulkOrders(orderIds, action) };
  } catch (error) {
    console.error("previewBulkOrdersAction", error);
    return { ok: false, error: "تعذّر تحضير المعاينة — عاود المحاولة." };
  }
}

export async function runBulkOrdersAction(req: BulkRequest): Promise<BulkRunResult> {
  const owner = await requireOwnerForBulk();
  if ("error" in owner) return { ok: false, error: owner.error };
  let result: BulkRunResult;
  try {
    result = await runBulkOrders(req, owner.email);
  } catch (error) {
    console.error("runBulkOrdersAction", error);
    return { ok: false, error: "انقطع الاتصال قبل بدء العملية — لم يتغيّر شيء. عاود المحاولة." };
  }
  if (result.ok) {
    revalidatePath("/admin/orders", "layout");
    if (result.outcomes.some((o) => o.result === "done" && (o.did === "cancelled" || o.did === "cancelled_archived"))) {
      revalidateCatalog();
    }
  }
  return result;
}
