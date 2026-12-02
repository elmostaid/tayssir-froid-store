import { escapeHtml } from "@/lib/pdf/htmlFallback";
import { STORE_WEBSITE, buildDocHeader, type StoreContact } from "@/lib/pdf/docParts";
import { formatMad } from "@/lib/format";
import { DELIVERY_AVAILABILITY, DELIVERY_COST_TIMING } from "@/lib/delivery";
import { SALE_CONFIRMED_STATUSES, type OrderStatus } from "@/lib/orders/orderStatus";
import type { OrderLineSummary, OrderSummary } from "@/lib/queries/orders";

type ReceiptStage = "preliminary" | "confirmed" | "cancelled" | "returned";

function receiptStage(status: string): ReceiptStage {
  if (status === "cancelled") return "cancelled";
  if (status === "returned") return "returned";
  if (SALE_CONFIRMED_STATUSES.includes(status as OrderStatus)) return "confirmed";
  return "preliminary";
}

const TITLES: Record<ReceiptStage, string> = {
  preliminary: "طلب أولي — في انتظار التأكيد",
  confirmed: "تأكيد الطلب",
  cancelled: "طلب ملغى",
  returned: "طلب مُرجَع",
};

/**
 * وصل الزبون (الرابط العمومي بمرجع ما كيتخمّنش). مستند للزبون: اسمو ومدينتو،
 * المنتجات بثمن البيع، والمبالغ. **أبداً** لا ثمن الشراء، لا الربح، لا
 * الملاحظات الداخلية، لا الهاتف ولا العنوان.
 *
 * الطلب الأولي (جديد / يحتاج مراجعة / تم التواصل) كيبيّن غير مجموع المنتجات:
 * مصاريف التوصيل والمبلغ النهائي ما كيبانو إلا فطلب مؤكد، وغير إلى كانو
 * مسجَّلين فعلاً فالطلبية.
 */
export function buildCustomerReceiptBodyHtml(
  order: OrderSummary,
  items: OrderLineSummary[],
  options: { iconSrc?: string; contact?: StoreContact } = {}
): string {
  const stage = receiptStage(order.status);
  const rows = items
    .map(
      (item, index) => `<tr>
        <td class="n">${index + 1}</td>
        <td class="name">${escapeHtml(item.productNameSnapshot)}</td>
        <td class="qty">${item.quantity}</td>
        <td class="money">${escapeHtml(formatMad(item.unitPriceSnapshot))}</td>
        <td class="money">${escapeHtml(formatMad(item.lineTotal))}</td>
      </tr>`
    )
    .join("");

  const confirmed = stage === "confirmed";
  const amounts = confirmed
    ? `<div class="row"><span>مصاريف التوصيل</span><span>${
        order.deliveryFee != null ? escapeHtml(formatMad(order.deliveryFee)) : `<span class="pending">غير محدَّدة بعد</span>`
      }</span></div>
      ${
        order.finalTotal != null
          ? `<div class="row grand"><span>المبلغ الإجمالي عند الاستلام</span><span>${escapeHtml(formatMad(order.finalTotal))}</span></div>`
          : ""
      }`
    : "";

  const footnote: Record<ReceiptStage, string> = {
    preliminary: `طريقة الدفع: الدفع عند الاستلام فقط. ${DELIVERY_AVAILABILITY}، و${DELIVERY_COST_TIMING}، فالمبلغ أعلاه لا يشملها بعد. هذا طلب أولي في انتظار تأكيد فريق Tayssir Froid.`,
    confirmed:
      order.finalTotal != null
        ? "طريقة الدفع: الدفع عند الاستلام. شكراً لثقتكم في Tayssir Froid."
        : `طريقة الدفع: الدفع عند الاستلام. ${DELIVERY_COST_TIMING}. شكراً لثقتكم في Tayssir Froid.`,
    cancelled: "هذا الطلب ملغى. للاستفسار تواصلوا مع Tayssir Froid.",
    returned: "هذا الطلب مُرجَع. للاستفسار تواصلوا مع Tayssir Froid.",
  };

  return `
    ${buildDocHeader({
      iconSrc: options.iconSrc ?? "/brand/icon-snowflake.png",
      title: TITLES[stage],
      numberLabel: "مرجع الطلب",
      number: order.publicReference,
      date: new Date(order.createdAt).toLocaleString("ar-MA"),
      contact: options.contact ?? { phone: null, website: STORE_WEBSITE },
    })}
    <section class="customer">
      <span class="k">الزبون</span><span class="v">${escapeHtml(order.customerName)}</span>
      <span class="k">المدينة</span><span class="v">${escapeHtml(order.customerCity)}</span>
    </section>
    <table class="items">
      <thead><tr><th class="n">#</th><th>المنتج</th><th class="qty">الكمية</th><th>ثمن الوحدة</th><th>المجموع</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="bottom">
      <section class="totals alone">
        <div class="row${confirmed ? "" : " grand solo"}"><span>مجموع المنتجات</span><span>${escapeHtml(formatMad(order.itemsSubtotal))}</span></div>
        ${amounts}
      </section>
    </div>
    <p class="footnote">${escapeHtml(footnote[stage])}</p>
  `;
}
