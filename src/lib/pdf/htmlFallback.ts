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

// تصميم للطباعة بالليزر أبيض وأسود (الإصلاح الخامس، 2026-12-02): خلفية بيضاء،
// خطوط وإطارات سوداء رقيقة، بلا مساحات ملوّنة كبيرة (تونر أقل)، وكل المقاسات
// بالملم/النقطة باش يطابق الورق.
const SHARED_STYLES = `
  @page { size: A4; margin: 10mm 10mm 13mm; }
  * { box-sizing: border-box; }
  html, body { background: #fff; }
  body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; color: #000; font-size: 10pt; line-height: 1.35; margin: 0; padding: 24px; }
  @media print { body { padding: 0; } }

  /* الرأس: الشعار والعنوان ومعلومات المحل من جهة، ورقم الطلبية كبير من الجهة الأخرى. */
  .doc-header { display: flex; justify-content: space-between; align-items: stretch; gap: 6mm; padding-bottom: 3mm; border-bottom: 1.5pt solid #000; }
  .brand { display: flex; align-items: center; gap: 3mm; }
  .brand .icon { width: 12mm; height: 12mm; filter: grayscale(1) brightness(0.35); }
  .brand .wordmark { font-size: 9pt; font-weight: 700; letter-spacing: 0.2pt; direction: ltr; unicode-bidi: isolate; }
  .brand h1 { font-size: 17pt; line-height: 1.15; margin: 0; font-weight: 700; }
  .brand .contact { margin-top: 1mm; font-size: 8.5pt; color: #222; }
  .brand .contact bdi { direction: ltr; unicode-bidi: isolate; }
  .order-box { border: 1.5pt solid #000; border-radius: 2mm; padding: 1.5mm 4mm; text-align: center; min-width: 50mm; display: flex; flex-direction: column; justify-content: center; }
  .order-box .label { font-size: 8.5pt; }
  .order-box .number { font-size: 20pt; line-height: 1.15; font-weight: 700; direction: ltr; unicode-bidi: isolate; }
  .order-box .date { font-size: 8.5pt; margin-top: 0.5mm; }

  /* بيانات الزبون: مضغوطة فإطار واحد. كل قيمة كتاخد اتجاهها من أول حرف فيها. */
  .customer { display: grid; grid-template-columns: auto 1fr auto 1fr; gap: 1.2mm 3mm; align-items: baseline; margin-top: 3mm; padding: 2.5mm 3mm; border: 0.75pt solid #000; border-radius: 1.5mm; }
  .customer .k { font-size: 8.5pt; color: #333; white-space: nowrap; }
  .customer .v { font-size: 10.5pt; font-weight: 700; unicode-bidi: plaintext; text-align: start; overflow-wrap: anywhere; }
  .customer .wide { grid-column: 2 / span 3; }

  /* ملاحظة الزبون: إطار بارز فوق الجدول، كل سطر كيبقى سطر. */
  .note-box { margin-top: 3mm; border: 2pt solid #000; border-radius: 1.5mm; padding: 2mm 3mm; break-inside: avoid; page-break-inside: avoid; }
  .note-box .title { font-size: 9.5pt; font-weight: 700; margin-bottom: 1mm; }
  .note-box .text { font-size: 12.5pt; line-height: 1.45; white-space: pre-line; unicode-bidi: plaintext; text-align: start; overflow-wrap: anywhere; }

  /* جدول المنتجات: رأس كيتعاود فكل صفحة، والسطر ما كيتقسمش بين جوج صفحات. */
  table.items { width: 100%; border-collapse: collapse; margin-top: 3mm; }
  table.items thead { display: table-header-group; }
  table.items tr { break-inside: avoid; page-break-inside: avoid; }
  table.items th { font-size: 8.5pt; font-weight: 700; text-align: right; padding: 1.5mm 1.5mm; border-top: 1.5pt solid #000; border-bottom: 1.5pt solid #000; white-space: nowrap; }
  table.items td { font-size: 9.5pt; line-height: 1.25; padding: 1.1mm 1.5mm; border-bottom: 0.5pt solid #777; vertical-align: middle; }
  table.items .n { width: 7mm; text-align: center; font-size: 8.5pt; color: #333; }
  table.items td.name { font-size: 10.5pt; font-weight: 700; unicode-bidi: plaintext; text-align: start; overflow-wrap: anywhere; }
  table.items td.variant { font-size: 9pt; min-width: 24mm; unicode-bidi: plaintext; text-align: start; }
  table.items td.sku { font-size: 9pt; white-space: nowrap; unicode-bidi: plaintext; text-align: start; }
  table.items .qty { width: 14mm; text-align: center; }
  table.items td.qty { font-size: 15pt; line-height: 1; font-weight: 700; }
  table.items td.money { white-space: nowrap; text-align: right; }
  table.items .check { width: 10mm; text-align: center; }
  .box { display: inline-block; width: 5.5mm; height: 5.5mm; border: 1.2pt solid #000; border-radius: 0.6mm; vertical-align: middle; }
  .items-summary { margin-top: 1.5mm; font-size: 8.5pt; color: #333; }

  /* أسفل البون: المراجعة النهائية والحسابات، ديما مجموعين فنفس الصفحة. */
  .bottom { display: flex; gap: 4mm; align-items: flex-start; margin-top: 3mm; break-inside: avoid; page-break-inside: avoid; }
  .review { flex: 1; border: 0.75pt solid #000; border-radius: 1.5mm; padding: 2mm 3mm; font-size: 9.5pt; }
  .review h2 { font-size: 10pt; margin: 0 0 1mm; }
  .review .item { display: flex; align-items: center; gap: 2.5mm; margin: 1.2mm 0; }
  .review .fill-line { display: flex; align-items: flex-end; gap: 2mm; margin-top: 2.5mm; white-space: nowrap; }
  .review .fill { flex: 1; border-bottom: 0.75pt dotted #000; height: 5mm; }
  .totals { flex: 1.1; border: 0.75pt solid #000; border-radius: 1.5mm; padding: 2mm 3mm; }
  .totals.alone { flex: none; width: 50%; margin-inline-start: auto; }
  .totals .row { display: flex; justify-content: space-between; gap: 3mm; margin: 1mm 0; font-size: 10pt; }
  .totals .row span:last-child { white-space: nowrap; }
  .totals .pending { font-size: 9pt; }
  .totals .grand { align-items: baseline; margin-top: 2mm; padding-top: 2mm; border-top: 1.5pt solid #000; font-weight: 700; }
  .totals .grand span:first-child { font-size: 11pt; white-space: nowrap; }
  .totals .grand span:last-child { font-size: 15pt; }
  .totals .grand.solo { margin-top: 0; padding-top: 0; border-top: none; }
  .totals .grand.pending span:last-child { font-size: 9.5pt; font-weight: 400; white-space: normal; text-align: left; }
  .footnote { margin-top: 3mm; font-size: 8.5pt; color: #222; text-align: center; }
`;

/** رقم الطلبية وترقيم الصفحات أسفل كل صفحة (CSS page margin boxes). */
function pageFooterCss(label: string): string {
  const safe = label.replace(/[^\w\- ]/g, "");
  return `@page { @bottom-center { content: "${safe}   ·   " counter(page) " / " counter(pages); direction: ltr; font-family: "PdfSans", "Segoe UI", Tahoma, Arial, sans-serif; font-size: 8.5pt; color: #222; } }`;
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
