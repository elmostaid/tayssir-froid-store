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
// التركوازي، المبلغ النهائي بالبرتقالي)، مع التحسينات العملية مدموجة فيه.
//
// ## استغلال الورقة (قواعد إلزامية لكل مستند طباعة — انظر AGENTS.md)
//
// كل المسافات (لا أحجام الخط) متغيّرات CSS، بثلاث درجات كثافة:
//   0 = عادية، 1 = مضغوطة، 2 = مضغوطة جداً
// htmlToPdf يجرّب الدرجات حسب الحاجة ويختار أقل عدد صفحات (بأقل ضغط)، وصفحة
// الطباعة المباشرة كتقدّر نفس الشي فالمتصفح (fitScript أسفله). أي قالب جديد
// يستعمل هاد المتغيّرات كيستافد أوتوماتيكياً.
//
// الحسابات والمراجعة ما كيتفصلوش على آخر سطر فالجدول (break-before: avoid):
// إلا ما بقاتش بلاصة، كيمشي معاهم آخر سطر على الأقل — ما كاينش صفحة فيها
// غير الحسابات.
const SHARED_STYLES = `
  :root { --gap: 12px; --cell-py: 5px; --cell-px: 8px; --lh: 1.3; --logo-h: 48px; --head-pb: 10px; --field-mb: 4px; --note-py: 8px; --review-py: 9px; --check-my: 3px; }
  :root[data-density="1"] { --gap: 8px; --cell-py: 3px; --lh: 1.2; --logo-h: 42px; --head-pb: 7px; --field-mb: 2px; --note-py: 6px; --review-py: 7px; --check-my: 2px; }
  :root[data-density="2"] { --gap: 6px; --cell-py: 2px; --cell-px: 6px; --lh: 1.12; --logo-h: 38px; --head-pb: 5px; --field-mb: 1px; --note-py: 4px; --review-py: 5px; --check-my: 1px; }

  @page { size: A4; margin: 10mm 10mm 13mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; padding: 24px; margin: 0; color: #292524; background: #fff; }
  @media print { body { padding: 0; } }

  /* الرأس الأصلي: الشعار، العنوان، والخط التركوازي — ورقم الطلبية كبير فالجهة الأخرى. */
  .letterhead { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #03AFB9; padding-bottom: var(--head-pb); margin-bottom: var(--gap); }
  .letterhead .logo { height: var(--logo-h); }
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
  .field { display: flex; justify-content: space-between; gap: 10px; margin-bottom: var(--field-mb); font-size: 13px; }
  .field span:first-child { color: #737373; white-space: nowrap; }
  .field span:last-child { max-width: 75%; text-align: left; unicode-bidi: plaintext; overflow-wrap: anywhere; }
  .customer .field span:last-child { font-weight: 600; }

  /* ملاحظة الزبون: إطار بلون المحل فوق الجدول، كل سطر كيبقى سطر. */
  .note-box { margin-top: var(--gap); padding: var(--note-py) 12px; background: #fff1e9; border: 1px solid #FB5A01; border-inline-start-width: 4px; border-radius: 6px; break-inside: avoid; page-break-inside: avoid; }
  .note-box .title { font-size: 12px; font-weight: bold; color: #d94e00; margin-bottom: 2px; }
  .note-box .text { font-size: 15px; line-height: 1.45; white-space: pre-line; unicode-bidi: plaintext; text-align: start; overflow-wrap: anywhere; }

  /* الجدول الأصلي (رأس تركوازي)، مع الترقيم والكمية بارزة. */
  table { width: 100%; border-collapse: collapse; margin-top: var(--gap); }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td { border: 1px solid #e5e5e5; padding: var(--cell-py) var(--cell-px); font-size: 13px; line-height: var(--lh); text-align: right; }
  th { background: #03AFB9; color: #fff; white-space: nowrap; }
  td { unicode-bidi: plaintext; }
  .n { width: 22px; text-align: center; }
  td.n { color: #737373; font-size: 11px; }
  td.name { font-weight: bold; font-size: 15px; }
  .qty { text-align: center; }
  td.qty { font-weight: bold; font-size: 18px; line-height: 1.1; }
  td.nowrap, td.money, .nobr { white-space: nowrap; }
  .check { width: 34px; text-align: center; }
  .box { display: inline-block; width: 5.5mm; height: 5.5mm; border: 1.5px solid #292524; border-radius: 3px; background: #fff; vertical-align: middle; flex: none; }
  .items-summary { margin-top: 4px; font-size: 13px; font-weight: bold; color: #292524; break-before: avoid; page-break-before: avoid; }
  /* نسخة التجهيز: عمود المربعات زايد، فالسطر شوية أضيق. */
  .slip.work th, .slip.work td { padding-inline: 6px; }
  .slip.work td.name { font-size: 14px; }
  .slip.work td.money, .slip.work td.nowrap { font-size: 12px; }

  /* أسفل المستند: الحسابات (والمراجعة فنسخة التجهيز) كتلة وحدة صغيرة، مربوطة
     بآخر سطر فالجدول باش ما تبقاش وحدها فصفحة. */
  .bottom { margin-top: var(--gap); break-before: avoid; page-break-before: avoid; }
  .bottom-row { break-inside: avoid; page-break-inside: avoid; }
  .bottom.work .bottom-row { display: flex; gap: 14px; align-items: flex-start; }
  .bottom.work .bottom-row > * { flex: 1; min-width: 0; }
  .totals .field.subtotal { font-weight: bold; }
  .totals .pending { color: #737373; }
  .field.total-final { margin-top: 6px; padding-top: 6px; border-top: 1px solid #292524; font-size: 16px; font-weight: bold; align-items: baseline; }
  .field.total-final span:first-child { color: #292524; }
  .field.total-final span:last-child { color: #FB5A01; font-size: 20px; }
  .field.total-final.pending span:last-child { color: #737373; font-size: 13px; font-weight: normal; }

  /* المراجعة النهائية (نسخة التجهيز فقط): مربعات واضحة، وعدد الكرطونات
     والتوقيع فسطر واحد بدل جوج. */
  .review { padding: var(--review-py) 12px; border: 1px solid #03AFB9; border-radius: 8px; background: #fff; }
  .review h2 { font-size: 13px; margin: 0 0 3px; color: #028189; }
  .review .item { display: flex; align-items: center; gap: 8px; margin: var(--check-my) 0; font-size: 13px; line-height: 1.25; }
  .review .fills { display: flex; gap: 12px; margin-top: 6px; }
  .review .fill-line { display: flex; align-items: flex-end; gap: 5px; font-size: 13px; white-space: nowrap; }
  .review .fill-line.cartons { flex: 0 0 38%; }
  .review .fill-line.signature { flex: 1; }
  .review .fill { flex: 1; min-width: 24px; border-bottom: 1px dotted #292524; height: 16px; }

  .note { margin: var(--gap) 0 0; font-size: 12px; color: #737373; break-before: avoid; page-break-before: avoid; }
`;

/**
 * صفحة الطباعة المباشرة (والاحتياط HTML): نفس اختيار الكثافة ديال htmlToPdf،
 * ولكن بتقدير فالمتصفح — كنقيسو المحتوى بعرض A4 القابل للطباعة ونختارو أقل
 * عدد صفحات بأقل ضغط، قبل الطباعة.
 */
const FIT_SCRIPT = `<script>
(function () {
  var MM = 96 / 25.4, W = 190 * MM, H = 274 * MM;
  function estimate() {
    var root = document.documentElement, body = document.body;
    var saved = body.getAttribute("style") || "";
    body.setAttribute("style", saved + ";width:" + W + "px;padding:0;margin:0");
    var hidden = Array.prototype.slice.call(document.querySelectorAll(".print-button,.fallback-notice"));
    hidden.forEach(function (el) { el.style.display = "none"; });
    var best = null;
    for (var d = 0; d <= 2; d++) {
      root.setAttribute("data-density", String(d));
      var h = body.scrollHeight;
      var thead = document.querySelector("thead");
      var th = thead ? thead.getBoundingClientRect().height : 0;
      var pages = h <= H ? 1 : 1 + Math.ceil((h - H) / (H - th));
      if (!best || pages < best.pages) best = { d: d, pages: pages };
      if (pages === 1) break;
    }
    hidden.forEach(function (el) { el.style.display = ""; });
    body.setAttribute("style", saved);
    root.setAttribute("data-density", String(best.d));
  }
  window.addEventListener("load", estimate);
  window.addEventListener("beforeprint", estimate);
})();
</script>`;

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
  ${mode === "pdf" ? "" : FIT_SCRIPT}
</body>
</html>`;
}
