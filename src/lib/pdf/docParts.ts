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
 * الرأس الأصلي ديال البون (الشعار الأصلي بالألوان + العنوان + الخط التركوازي)،
 * مع معلومات المحل ورقم الطلبية كبير فالجهة الأخرى.
 */
export function buildLetterhead(args: {
  logoSrc: string;
  title: string;
  /** شارة صغيرة حدا العنوان (مثلاً «نسخة التجهيز الداخلية»). */
  badge?: string;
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
    <div class="letterhead">
      <img src="${args.logoSrc}" alt="Tayssir Froid" class="logo" />
      <div class="title-block">
        <h1>${escapeHtml(args.title)}${args.badge ? ` <span class="copy-badge">${escapeHtml(args.badge)}</span>` : ""}</h1>
        <div class="contact">${contactParts.join(" &nbsp;·&nbsp; ")}</div>
      </div>
      <div class="order-ref">
        <div class="label">${escapeHtml(args.numberLabel)}</div>
        <div class="number">${escapeHtml(args.number)}</div>
        <div class="date">${escapeHtml(args.date)}</div>
      </div>
    </div>`;
}

/** مربع فارغ حقيقي (~5.5 ملم) للعلامة بالقلم. */
export const CHECKBOX = `<span class="box"></span>`;

/**
 * رموز الموديلات والمراجع (WD-80، LG-450، R410A-11) ما كيتقسموش على جوج أسطر
 * عند الشرطة: كيتلفّو فـ<span class="nobr">. كيتطبّق على نص مُهرَّب (escapeHtml).
 */
export function keepCodesTogether(escaped: string): string {
  return escaped.replace(/[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)+/g, (code) => `<span class="nobr">${code}</span>`);
}
