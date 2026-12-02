// قالب HTML المشترك لبون الطلبية ووصل الزبون، فثلاث أوضاع:
//   - "pdf": المصدر ديال ملف PDF الحقيقي (htmlToPdf.ts، Chromium) — خط مدمج،
//     بلا أي زر ولا تنبيه.
//   - "print": صفحة الطباعة المباشرة فلوحة الإدارة.
//   - "fallback": احتياط نادر إلا ما قدرش Chromium يخدم (مشكل فالبنية التحتية)،
//     باش يبقى البون قابل للطباعة ديما.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// نفس الهوية البصرية ديال البون الأصلي (الشعار، الخط التركوازي، رأس الجدول
// التركوازي، المبلغ النهائي بالبرتقالي)، مع التحسينات العملية مدموجة فيه:
// رقم الطلبية واضح، ترقيم المنتجات، الكمية بارزة، ملاحظة الزبون فإطار،
// وفنسخة التجهيز: مربعات التأشير والمراجعة النهائية. الألوان كتتطبع حتى
// بالأبيض والأسود (رمادي فاتح/متوسط، والكتابة فوقهم واضحة).
const SHARED_STYLES = `
  @page { size: A4; margin: 12mm 12mm 14mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; padding: 24px; margin: 0; color: #292524; background: #fff; }
  @media print { body { padding: 0; } }

  /* الرأس الأصلي: الشعار، العنوان، والخط التركوازي — ورقم الطلبية كبير فالجهة الأخرى. */
  .letterhead { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #03AFB9; padding-bottom: 10px; margin-bottom: 12px; }
  .letterhead .logo { height: 48px; }
  .letterhead .title-block { flex: 1; }
  .letterhead h1 { font-size: 18px; margin: 0; }
  .letterhead .copy-badge { display: inline-block; margin-inline-start: 6px; padding: 1px 8px; border: 1px solid #028189; border-radius: 999px; font-size: 11px; font-weight: 600; color: #028189; vertical-align: middle; }
  .letterhead .contact { margin-top: 3px; font-size: 11px; color: #737373; }
  .letterhead .contact bdi { direction: ltr; unicode-bidi: isolate; }
  .letterhead .order-ref { text-align: left; }
  .letterhead .order-ref .label { font-size: 11px; color: #737373; }
  .letterhead .order-ref .number { font-size: 22px; line-height: 1.2; font-weight: bold; color: #292524; direction: ltr; unicode-bidi: isolate; }
  .letterhead .order-ref .date { font-size: 11px; color: #737373; }

  /* بيانات الزبون: نفس سطور «التسمية … القيمة» الأصلية، فجوج أعمدة. */
  .customer { display: grid; grid-template-columns: 1fr 1fr; column-gap: 28px; }
  .field { display: flex; justify-content: space-between; gap: 10px; margin-bottom: 4px; font-size: 13px; }
  .field span:first-child { color: #737373; white-space: nowrap; }
  .field span:last-child { max-width: 75%; text-align: left; unicode-bidi: plaintext; overflow-wrap: anywhere; }
  .customer .field span:last-child { font-weight: 600; }

  /* ملاحظة الزبون: إطار بلون المحل فوق الجدول، كل سطر كيبقى سطر. */
  .note-box { margin-top: 10px; padding: 8px 12px; background: #fff1e9; border: 1px solid #FB5A01; border-inline-start-width: 4px; border-radius: 6px; break-inside: avoid; page-break-inside: avoid; }
  .note-box .title { font-size: 12px; font-weight: bold; color: #d94e00; margin-bottom: 2px; }
  .note-box .text { font-size: 15px; line-height: 1.5; white-space: pre-line; unicode-bidi: plaintext; text-align: start; overflow-wrap: anywhere; }

  /* الجدول الأصلي (رأس تركوازي)، مع الترقيم والكمية بارزة. */
  table { width: 100%; border-collapse: collapse; margin-top: 12px; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 1px solid #e5e5e5; padding: 5px 8px; font-size: 13px; line-height: 1.3; text-align: right; }
  th { background: #03AFB9; color: #fff; white-space: nowrap; }
  td { unicode-bidi: plaintext; }
  .n { width: 22px; text-align: center; }
  td.n { color: #737373; font-size: 11px; }
  td.name { font-weight: bold; font-size: 15px; }
  .qty { text-align: center; }
  td.qty { font-weight: bold; font-size: 18px; }
  td.nowrap, td.money { white-space: nowrap; }
  .check { width: 34px; text-align: center; }
  .box { display: inline-block; width: 5.5mm; height: 5.5mm; border: 1.5px solid #292524; border-radius: 3px; background: #fff; vertical-align: middle; }
  .items-summary { margin-top: 5px; font-size: 13px; font-weight: bold; color: #292524; }
  /* نسخة التجهيز: عمود المربعات زايد، فالسطر شوية أضيق باش تبقى فنفس عدد الصفحات. */
  .slip.work th, .slip.work td { padding: 4px 6px; }
  .slip.work td.name { font-size: 14px; }
  .slip.work td.money, .slip.work td.nowrap { font-size: 12px; }

  /* الحسابات الأصلية: المبلغ النهائي كبير بالبرتقالي. ديما مجموعين مع المراجعة. */
  .bottom { break-inside: avoid; page-break-inside: avoid; }
  /* نسخة التجهيز: المراجعة والحسابات جنب لجنب باش يبقاو فنفس الصفحة. */
  .bottom-row { display: block; }
  .bottom.work .bottom-row { display: flex; gap: 16px; align-items: flex-start; }
  .bottom.work .bottom-row > * { flex: 1; }
  .totals { margin-top: 12px; }
  .totals .field.subtotal { font-weight: bold; }
  .totals .pending { color: #737373; }
  .field.total-final { margin-top: 8px; padding-top: 8px; border-top: 1px solid #292524; font-size: 16px; font-weight: bold; align-items: baseline; }
  .field.total-final span:first-child { color: #292524; }
  .field.total-final span:last-child { color: #FB5A01; font-size: 20px; }
  .field.total-final.pending span:last-child { color: #737373; font-size: 13px; font-weight: normal; }

  /* المراجعة النهائية (نسخة التجهيز فقط). */
  .review { margin-top: 12px; padding: 10px 12px; border: 1px solid #03AFB9; border-radius: 8px; background: #fff; }
  .review h2 { font-size: 13px; margin: 0 0 6px; color: #028189; }
  .review .item { display: flex; align-items: center; gap: 8px; margin: 5px 0; font-size: 13px; }
  .review .fill-line { display: flex; align-items: flex-end; gap: 6px; margin-top: 10px; font-size: 13px; white-space: nowrap; }
  .review .fill { flex: 1; border-bottom: 1px dotted #292524; height: 16px; }

  .note { margin-top: 14px; font-size: 12px; color: #737373; }
`;

/** رقم الطلبية وترقيم الصفحات أسفل كل صفحة (CSS page margin boxes). */
function pageFooterCss(label: string): string {
  const safe = label.replace(/[^\w\- ]/g, "");
  return `@page { @bottom-center { content: "${safe}   ·   " counter(page) " / " counter(pages); direction: ltr; font-family: "PdfSans", "Segoe UI", Tahoma, Arial, sans-serif; font-size: 11px; font-weight: 600; color: #525252; } }`;
}

// نُستعمل في مكانين: (1) بديل عند فشل توليد PDF (banner تنبيه)، و(2) صفحة
// الطباعة المباشرة في لوحة الإدارة (زر "طباعة أو حفظ PDF" بدل التنبيه،
// يختفي عند الطباعة الفعلية). نفس التنسيق (@page A4) في الحالتين.
export function wrapHtmlDocument(
  title: string,
  bodyHtml: string,
  options: { mode?: "fallback" | "print" | "pdf"; fontCss?: string; pageLabel?: string } = {}
): string {
  const mode = options.mode ?? "fallback";
  const banner =
    mode === "pdf"
      ? ""
      : mode === "fallback"
      ? `<div class="fallback-notice">
          تعذّر توليد PDF مباشرة لهذا الطلب. هذه نسخة HTML بنفس المعلومات — استعمل
          طباعة المتصفح (Ctrl+P) لحفظها كـPDF عند الحاجة.
        </div>`
      : `<button type="button" class="print-button" onclick="window.print()">🖨 طباعة أو حفظ PDF</button>`;

  const extraStyles =
    mode === "pdf"
      ? `${options.fontCss ?? ""}
         body { font-family: "PdfSans", "Segoe UI", Tahoma, Arial, sans-serif; padding: 0; }`
      : mode === "fallback"
      ? `.fallback-notice { background: #fff1e9; border: 1px solid #FB5A01; padding: 10px; border-radius: 6px; margin-bottom: 16px; font-size: 12px; }
         @media print { .fallback-notice { display: none; } }`
      : `.print-button { background: #03AFB9; color: #fff; border: none; border-radius: 8px; padding: 10px 20px; font-size: 14px; font-weight: 600; cursor: pointer; margin-bottom: 16px; }
         @media print { .print-button { display: none; } }`;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
${SHARED_STYLES}
${options.pageLabel ? pageFooterCss(options.pageLabel) : ""}
${extraStyles}
</style>
</head>
<body>
  ${banner}
  ${bodyHtml}
</body>
</html>`;
}
