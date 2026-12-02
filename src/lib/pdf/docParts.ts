import { escapeHtml } from "@/lib/pdf/htmlFallback";
import { toLocalMoroccanPhone } from "@/lib/phone";

/** موقع المحل كما يُطبع فالبون والوصل. */
export const STORE_WEBSITE = "www.tayssirfroid.com";

export type StoreContact = { phone: string | null; website: string };

/** رقم الاتصال الرسمي (نفس رقم واتساب المعروض فالموقع) بصيغة محلية مقروءة: 07 22 08 34 58. */
export function storeContactFromSettings(whatsappNumber: string): StoreContact {
  const local = toLocalMoroccanPhone(whatsappNumber);
  return {
    phone: local ? local.replace(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5") : null,
    website: STORE_WEBSITE,
  };
}

/**
 * رأس المستند المشترك (البون والوصل): الشعار بالأسود (أيقونة + Tayssir Froid،
 * بلا مساحة ملوّنة كبيرة)، العنوان، معلومات المحل، ورقم الطلبية كبير.
 */
export function buildDocHeader(args: {
  iconSrc: string;
  title: string;
  numberLabel: string;
  number: string;
  date: string;
  contact: StoreContact;
}): string {
  const contactParts = [
    args.contact.phone ? `الهاتف: <bdi>${escapeHtml(args.contact.phone)}</bdi>` : "",
    `<bdi>${escapeHtml(args.contact.website)}</bdi>`,
  ].filter(Boolean);
  return `
    <header class="doc-header">
      <div class="brand">
        <img src="${args.iconSrc}" alt="" class="icon" />
        <div>
          <div class="wordmark">Tayssir Froid</div>
          <h1>${escapeHtml(args.title)}</h1>
          <div class="contact">${contactParts.join(" &nbsp;·&nbsp; ")}</div>
        </div>
      </div>
      <div class="order-box">
        <div class="label">${escapeHtml(args.numberLabel)}</div>
        <div class="number">${escapeHtml(args.number)}</div>
        <div class="date">${escapeHtml(args.date)}</div>
      </div>
    </header>`;
}

/** مربع فارغ حقيقي (~5.5 ملم) للعلامة بالقلم. */
export const CHECKBOX = `<span class="box"></span>`;
