import { escapeHtml } from "@/lib/pdf/htmlFallback";
import { formatMad } from "@/lib/format";
import { DELIVERY_AVAILABILITY, DELIVERY_COST_TIMING } from "@/lib/delivery";
import type { OrderLineSummary, OrderSummary } from "@/lib/queries/orders";

/**
 * وصل الزبون (HTML) — نفس المحتوى اللي كان كيتعرض للزبون، ومنو كيتولّد PDF
 * حقيقي (htmlToPdf). مستند للزبون: غير اسمو ومدينتو، المنتجات بالثمن ديال
 * البيع، والمجموع. **أبداً** لا ثمن الشراء، لا الربح، لا الملاحظات الداخلية،
 * لا الهاتف ولا العنوان (الرابط عمومي بمرجع ما كيتخمّنش).
 */
export function buildCustomerReceiptBodyHtml(
  order: OrderSummary,
  items: OrderLineSummary[],
  options: { logoSrc?: string } = {}
): string {
  const rows = items
    .map(
      (item) => `<tr>
        <td>${escapeHtml(item.productNameSnapshot)}</td>
        <td>${item.quantity}</td>
        <td class="nowrap">${escapeHtml(formatMad(item.unitPriceSnapshot))}</td>
        <td class="nowrap">${escapeHtml(formatMad(item.lineTotal))}</td>
      </tr>`
    )
    .join("");

  return `
    <div class="letterhead">
      <img src="${options.logoSrc ?? "/brand/logo-tayssir-froid.png"}" alt="Tayssir Froid" class="logo" />
      <div class="title-block">
        <h1>تأكيد الطلب</h1>
        <p class="order-number">${escapeHtml(order.publicReference)}</p>
      </div>
    </div>
    <div class="field"><span>التاريخ</span><span>${escapeHtml(new Date(order.createdAt).toLocaleString("ar-MA"))}</span></div>
    <div class="field"><span>اسم الزبون</span><span>${escapeHtml(order.customerName)}</span></div>
    <div class="field"><span>المدينة</span><span>${escapeHtml(order.customerCity)}</span></div>
    <table>
      <thead><tr><th>المنتج</th><th>الكمية</th><th>ثمن الوحدة</th><th>المجموع</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="field" style="margin-top:12px;font-weight:bold;"><span>مجموع المنتجات</span><span>${escapeHtml(formatMad(order.itemsSubtotal))}</span></div>
    <p class="note">
      طريقة الدفع: الدفع عند الاستلام فقط. ${DELIVERY_AVAILABILITY}، و${DELIVERY_COST_TIMING}،
      فالمبلغ أعلاه لا يشملها بعد. هذا طلب أولي في انتظار تأكيد فريق Tayssir Froid.
    </p>
  `;
}
