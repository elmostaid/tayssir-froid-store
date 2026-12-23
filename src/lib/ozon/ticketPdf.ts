import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";

/**
 * تيكيتات OzonExpress بمقاس 100×100 مم «الحقيقي» لطابعة التيكيتات الحرارية.
 *
 * التيكيت الرسمي كيجي من OzonExpress صفحة كاملة بلا هامش (أو فوسط ورقة A4)،
 * فالطابعة كتصغّرو ولا كتقصّ الأطراف، وملي كتطبع بزاف دفعة وحدة كيتداخل الكتابة
 * بين الملصقات. هنا كنحطّو **كل صفحة من الملف الرسمي كما هي** (نفس الرسم
 * المتجهي، نفس الخطوط، نفس الصور، نفس الباركود وQR) فصفحة جديدة 100×100 مم،
 * مصغّرة بنفس النسبة فالطول والعرض باش تدخل كاملة داخل هامش 2 مم من كل جهة،
 * وفالوسط. لا قصّ، لا تمطيط، لا تحويل لصورة، فما كاتضيع حتى جودة.
 *
 * صفحة لكل كرطونة: كل صفحة فالملف الرسمي كتولّي صفحة 100×100 مستقلة.
 */

const MM = 72 / 25.4;
/** 100 مم بالنقط (PDF points). */
export const TICKET_SIDE_PT = 100 * MM;
/** هامش 2 مم من كل جهة (كما فالنموذج اللي نجح فتطبيق الطابعة). */
export const TICKET_MARGIN_PT = 2 * MM;
/** حدود معقولة لملف التيكيتات الرسمي (حماية من جواب غريب). */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCE_PAGES = 200;

export class TicketPdfError extends Error {}

export interface FittedTickets {
  pdf: Uint8Array;
  pages: number;
  /** صفحات رسمية ماشي مربعة (مثلاً ورقة A4): كتدخل كاملة ولكن صغيرة — كنسجلوها للمراجعة. */
  nonSquarePages: number;
}

/** هل البايتات فعلاً ملف PDF (ماشي صفحة HTML ديال خطأ)؟ */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  return head.includes("%PDF-");
}

/**
 * كيحوّل ملف التيكيتات الرسمي لملف فيه صفحة 100×100 مم لكل تيكيت، بهامش 2 مم.
 * `title` كيتكتب فخصائص الملف (رقم الطلبية ووقت التوليد).
 */
export async function fitTicketsTo100mm(source: Uint8Array, title: string): Promise<FittedTickets> {
  if (source.byteLength === 0 || source.byteLength > MAX_SOURCE_BYTES || !looksLikePdf(source)) {
    throw new TicketPdfError("ملف التيكيتات من OzonExpress ماشي PDF صالح.");
  }
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(source, { updateMetadata: false });
  } catch {
    throw new TicketPdfError("تعذّرت قراءة ملف التيكيتات من OzonExpress.");
  }
  const pages = src.getPages();
  if (pages.length === 0 || pages.length > MAX_SOURCE_PAGES) {
    throw new TicketPdfError(`عدد صفحات غير متوقع فملف التيكيتات (${pages.length}).`);
  }

  const out = await PDFDocument.create();
  out.setTitle(title);
  out.setProducer("tayssirfroid.com — OzonExpress 100x100");
  out.setCreator("tayssirfroid.com");

  const box = TICKET_SIDE_PT - 2 * TICKET_MARGIN_PT;
  let nonSquarePages = 0;
  for (const page of pages) {
    // الصفحة الظاهرة كاملة (CropBox)، بلا ما نقصّو منها والو.
    const crop = page.getCropBox();
    const embedded = await out.embedPage(page, {
      left: crop.x,
      bottom: crop.y,
      right: crop.x + crop.width,
      top: crop.y + crop.height,
    });
    if (Math.abs(crop.width / crop.height - 1) > 0.05) nonSquarePages++;
    // نفس النسبة فالاتجاهين: الرسم ما يتمطّطش.
    const scale = Math.min(box / crop.width, box / crop.height);
    const w = crop.width * scale;
    const h = crop.height * scale;
    const target = out.addPage([TICKET_SIDE_PT, TICKET_SIDE_PT]);
    target.drawPage(embedded, {
      x: (TICKET_SIDE_PT - w) / 2,
      y: (TICKET_SIDE_PT - h) / 2,
      xScale: scale,
      yScale: scale,
    });
    // إلا كانت الصفحة الأصلية مدوّرة، الصفحة المربعة كتدوّر بحالها (وكتبقى مربعة وفالوسط).
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    if (rotation) target.setRotation(degrees(rotation));
  }

  const pdf = await out.save();
  return { pdf, pages: pages.length, nonSquarePages };
}

/**
 * وضع تجريبي (mock) فقط: ملف «تيكيتات» مزيف صفحة لكل كرطونة، موسوم بوضوح، باش
 * نجرّبو نفس السلسلة (تحويل + تحميل) بلا OzonExpress. ماشي تيكيت حقيقي.
 */
export async function mockTicketsSource(
  parcels: { trackingNumber: string; seq: number }[],
  parcelCount: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const p of parcels) {
    // كالرسمي: صفحة مربعة بلا هامش، والكتابة حتى للأطراف.
    const page = doc.addPage([TICKET_SIDE_PT, TICKET_SIDE_PT]);
    page.drawRectangle({ x: 0, y: 0, width: TICKET_SIDE_PT, height: TICKET_SIDE_PT, borderColor: rgb(0.8, 0.1, 0.1), borderWidth: 4 });
    page.drawText("TEST - NOT A REAL OZONEXPRESS TICKET", { x: 12, y: 240, size: 11, font, color: rgb(0.7, 0.3, 0) });
    page.drawText(p.trackingNumber.replace(/[^\x20-\x7e]/g, "?"), { x: 12, y: 150, size: 18, font });
    page.drawText(`Carton ${p.seq}/${parcelCount}`, { x: 12, y: 110, size: 14, font });
  }
  return doc.save();
}
