import { displayCustomerAddress } from "@/lib/orders/customerAddress";
import { escapeHtml } from "@/lib/pdf/htmlFallback";
import { CHECKBOX, STORE_WEBSITE, buildDocHeader, type StoreContact } from "@/lib/pdf/docParts";
import { splitProductNameSnapshot } from "@/lib/orders/productNameSnapshot";
import { formatMad } from "@/lib/format";
import type { AdminOrderDetail, AdminOrderItem } from "@/lib/queries/adminOrders";

/**
 * «بون الطلبية» (الإصلاح الخامس، 2026-12-02): أداة العمل اليومية فالمحل.
 * كيتطبع A4 أبيض وأسود، العامل كيجمع المنتجات ويدير علامة بالقلم فالمربع،
 * كيراجع، ومن بعد البون كيدخل فالكرطونة مع السلعة للزبون.
 *
 * لهذا: ما فيه حتى معلومة داخلية — لا ثمن الشراء، لا الربح، لا الملاحظات
 * الداخلية، لا حالة الطلب ولا المصدر. غير بيانات الزبون، ملاحظة البون، المنتجات
 * بثمن البيع، والمبالغ المسجلة فعلاً فالطلبية.
 *
 * - "work": نسخة المحل (مربعات العلامة + المراجعة النهائية).
 * - "customer": نسخة نظيفة للزبون (بلا مربعات ولا مراجعة).
 *
 * نفس المحتوى كيُستعمل للـPDF وصفحة الطباعة المباشرة والاحتياط HTML.
 */
export type SlipCopy = "work" | "customer";

export function buildPickingSlipBodyHtml(
  order: AdminOrderDetail,
  items: AdminOrderItem[],
  options: { iconSrc?: string; contact?: StoreContact; copy?: SlipCopy } = {}
): string {
  const work = (options.copy ?? "work") === "work";
  const contact = options.contact ?? { phone: null, website: STORE_WEBSITE };
  const lines = items.map((item) => ({ item, ...splitProductNameSnapshot(item.productNameSnapshot) }));
  const hasVariant = lines.some((line) => line.variantName);
  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);

  const rows = lines
    .map(
      ({ item, productName, variantName }, index) => `<tr>
        <td class="n">${index + 1}</td>
        <td class="name">${escapeHtml(productName)}</td>
        <td class="sku">${escapeHtml(item.skuSnapshot)}</td>
        ${hasVariant ? `<td class="variant">${escapeHtml(variantName ?? "")}</td>` : ""}
        <td class="qty">${item.quantity}</td>
        <td class="money">${escapeHtml(formatMad(item.unitPriceSnapshot))}</td>
        <td class="money">${escapeHtml(formatMad(item.lineTotal))}</td>
        ${work ? `<td class="check">${CHECKBOX}</td>` : ""}
      </tr>`
    )
    .join("");

  const note = order.customerNotes?.trim();

  // المبالغ المسجلة فالطلبية فقط: لا مصاريف توصيل ولا مبلغ نهائي مفترَض.
  const totals = `
    <section class="totals${work ? "" : " alone"}">
      <div class="row"><span>مجموع المنتجات</span><span>${escapeHtml(formatMad(order.itemsSubtotal))}</span></div>
      <div class="row"><span>مصاريف التوصيل</span><span>${
        order.deliveryFee != null ? escapeHtml(formatMad(order.deliveryFee)) : `<span class="pending">غير محدَّدة بعد</span>`
      }</span></div>
      ${
        order.finalTotal != null
          ? `<div class="row grand"><span>المبلغ الإجمالي عند الاستلام</span><span>${escapeHtml(formatMad(order.finalTotal))}</span></div>`
          : `<div class="row grand pending"><span>المبلغ الإجمالي عند الاستلام</span><span>يُحدَّد بعد تأكيد التوصيل</span></div>`
      }
    </section>`;

  const review = work
    ? `<section class="review">
        <h2>المراجعة النهائية</h2>
        <div class="item">${CHECKBOX}<span>تم جمع جميع المنتجات بالكميات المطلوبة.</span></div>
        <div class="item">${CHECKBOX}<span>تم التحقق من ملاحظات الزبون.</span></div>
        <div class="item">${CHECKBOX}<span>تمت مراجعة الطلبية قبل التغليف.</span></div>
        <div class="fill-line"><span>عدد الكرطونات:</span><span class="fill"></span></div>
        <div class="fill-line"><span>اسم أو توقيع المجهز:</span><span class="fill"></span></div>
      </section>`
    : "";

  return `
    ${buildDocHeader({
      iconSrc: options.iconSrc ?? "/brand/icon-snowflake.png",
      title: "بون الطلبية",
      numberLabel: "رقم الطلبية",
      number: order.orderNumber,
      date: new Date(order.createdAt).toLocaleString("ar-MA"),
      contact,
    })}
    <section class="customer">
      <span class="k">الزبون</span><span class="v">${escapeHtml(order.customerName)}</span>
      <span class="k">الهاتف</span><span class="v">${escapeHtml(order.customerPhone)}</span>
      <span class="k">المدينة</span><span class="v">${escapeHtml(order.customerCity)}</span>
      <span class="k">العنوان</span><span class="v">${escapeHtml(displayCustomerAddress(order.customerAddress))}</span>
    </section>
    ${
      note
        ? `<section class="note-box"><div class="title">ملاحظة الزبون</div><div class="text">${escapeHtml(note)}</div></section>`
        : ""
    }
    <table class="items">
      <thead><tr>
        <th class="n">#</th><th>المنتج</th><th>SKU</th>${hasVariant ? "<th>المتغير / الموديل</th>" : ""}
        <th class="qty">الكمية</th><th>ثمن الوحدة</th><th>المجموع</th>${work ? `<th class="check">✓</th>` : ""}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="items-summary">عدد المنتجات: ${items.length} &nbsp;·&nbsp; مجموع القطع: ${pieces}</div>
    <div class="bottom">${review}${totals}</div>
    <p class="footnote">الدفع عند الاستلام. شكراً لثقتكم في Tayssir Froid.</p>
  `;
}
