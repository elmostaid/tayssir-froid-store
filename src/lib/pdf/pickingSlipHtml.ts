import { displayCustomerAddress } from "@/lib/orders/customerAddress";
import { escapeHtml } from "@/lib/pdf/htmlFallback";
import { CHECKBOX, STORE_WEBSITE, buildLetterhead, keepCodesTogether, type StoreContact } from "@/lib/pdf/docParts";
import { splitProductNameSnapshot } from "@/lib/orders/productNameSnapshot";
import { formatMad } from "@/lib/format";
import type { AdminOrderDetail, AdminOrderItem } from "@/lib/queries/adminOrders";

/**
 * «بون الطلبية» — نفس الهوية البصرية ديال البون الأصلي (الشعار، التركوازي،
 * البرتقالي)، فجوج نسخ:
 *
 * - "main" (الافتراضية): البون الرئيسي اللي كيتعرض على الهاتف، كيتصوّر ولا
 *   كيتصيفط للزبون فواتساب، وكيتطبع بالألوان ولا بالأبيض والأسود.
 * - "work": نسخة التجهيز الداخلية — نفس البون + مربع التأشير قدام كل منتج،
 *   والمراجعة النهائية (عدد الكرطونات، اسم/توقيع المجهز).
 *
 * فجوج النسخ: لا ثمن الشراء، لا الربح، لا الملاحظات الداخلية، لا حالة الطلب.
 * المبالغ: غير اللي مسجلة فعلاً فالطلبية.
 */
export type SlipCopy = "main" | "work";

export function buildPickingSlipBodyHtml(
  order: AdminOrderDetail,
  items: AdminOrderItem[],
  options: { logoSrc?: string; contact?: StoreContact; copy?: SlipCopy } = {}
): string {
  const work = options.copy === "work";
  const contact = options.contact ?? { phone: null, website: STORE_WEBSITE };
  const lines = items.map((item) => ({ item, ...splitProductNameSnapshot(item.productNameSnapshot) }));
  const hasVariant = lines.some((line) => line.variantName);
  const pieces = items.reduce((sum, item) => sum + item.quantity, 0);

  const rows = lines
    .map(
      ({ item, productName, variantName }, index) => `<tr>
        <td class="n">${index + 1}</td>
        <td class="name">${keepCodesTogether(escapeHtml(productName))}</td>
        <td class="nowrap">${escapeHtml(item.skuSnapshot)}</td>
        ${hasVariant ? `<td>${keepCodesTogether(escapeHtml(variantName ?? ""))}</td>` : ""}
        <td class="qty">${item.quantity}</td>
        <td class="money">${escapeHtml(formatMad(item.unitPriceSnapshot))}</td>
        <td class="money">${escapeHtml(formatMad(item.lineTotal))}</td>
        ${work ? `<td class="check">${CHECKBOX}</td>` : ""}
      </tr>`
    )
    .join("");

  const note = order.customerNotes?.trim();

  const review = work
    ? `<section class="review">
        <h2>المراجعة النهائية</h2>
        <div class="item">${CHECKBOX}<span>تم جمع جميع المنتجات بالكميات المطلوبة.</span></div>
        <div class="item">${CHECKBOX}<span>تم التحقق من ملاحظات الزبون.</span></div>
        <div class="item">${CHECKBOX}<span>تمت مراجعة الطلبية قبل التغليف.</span></div>
        <div class="fills">
          <div class="fill-line cartons"><span>عدد الكرطونات:</span><span class="fill"></span></div>
          <div class="fill-line signature"><span>اسم أو توقيع المجهز:</span><span class="fill"></span></div>
        </div>
      </section>`
    : "";

  return `<div class="slip${work ? " work" : ""}">
    ${buildLetterhead({
      logoSrc: options.logoSrc ?? "/brand/logo-tayssir-froid.png",
      title: "بون الطلبية",
      badge: work ? "نسخة التجهيز الداخلية" : undefined,
      numberLabel: "رقم الطلبية",
      number: order.orderNumber,
      date: new Date(order.createdAt).toLocaleString("ar-MA"),
      contact,
    })}
    <div class="customer">
      <div class="field"><span>اسم الزبون</span><span>${escapeHtml(order.customerName)}</span></div>
      <div class="field"><span>رقم الهاتف</span><span>${escapeHtml(order.customerPhone)}</span></div>
      <div class="field"><span>المدينة</span><span>${escapeHtml(order.customerCity)}</span></div>
      <div class="field"><span>العنوان</span><span>${escapeHtml(displayCustomerAddress(order.customerAddress))}</span></div>
    </div>
    ${
      note
        ? `<div class="note-box"><div class="title">ملاحظة الزبون</div><div class="text">${escapeHtml(note)}</div></div>`
        : ""
    }
    <table>
      <thead><tr>
        <th class="n">#</th><th>المنتج</th><th>SKU</th>${hasVariant ? "<th>المتغير / الموديل</th>" : ""}
        <th class="qty">الكمية</th><th>ثمن الوحدة</th><th>المجموع</th>${work ? `<th class="check">✓</th>` : ""}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="items-summary">عدد المنتجات: ${items.length} &nbsp;·&nbsp; مجموع القطع: ${pieces}</div>
    <div class="bottom${work ? " work" : ""}">
      <div class="bottom-row">
        ${review}
        <div class="totals">
          <div class="field subtotal"><span>مجموع المنتجات</span><span>${escapeHtml(formatMad(order.itemsSubtotal))}</span></div>
          <div class="field"><span>مصاريف التوصيل</span><span>${
            order.deliveryFee != null ? escapeHtml(formatMad(order.deliveryFee)) : `<span class="pending">غير محدَّدة بعد</span>`
          }</span></div>
          ${
            order.finalTotal != null
              ? `<div class="field total-final"><span>المبلغ الإجمالي عند الاستلام</span><span>${escapeHtml(formatMad(order.finalTotal))}</span></div>`
              : `<div class="field total-final pending"><span>المبلغ الإجمالي عند الاستلام</span><span>يُحدَّد بعد تأكيد التوصيل</span></div>`
          }
        </div>
      </div>
      <p class="note">طريقة الدفع: الدفع عند الاستلام. شكراً لثقتكم في Tayssir Froid.</p>
    </div>
  </div>`;
}
