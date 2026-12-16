<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Print documents (slips, receipts, any future PDF/print page) — mandatory paper rules

These rules are permanent standards. Every print document must follow them, and `src/lib/pdf/__tests__/render.test.ts` (`expectPaperRules`) enforces them. Do not weaken or skip those tests.

1. **A4, safe margins.** `@page { size: A4; margin: 10mm 10mm 13mm }` (shared in `SHARED_STYLES`, `src/lib/pdf/htmlFallback.ts`). The bottom margin holds the page footer.
2. **No extra page unless it is truly needed.** Each document is rendered at density 0. If it takes more than one page, `htmlToPdfWithInfo` (`src/lib/pdf/htmlToPdf.ts`) retries at densities 1 and 2 and keeps the fewest pages at the lowest density. The direct-print page does the same estimate in the browser (`FIT_SCRIPT`).
3. **Density changes spacing only.** It may change paddings, gaps, line-height and logo height through the CSS variables on `:root[data-density]`. It must never change font sizes, the 5.5mm checkboxes, or any content. New templates must use these variables (`--gap`, `--cell-py`, `--lh`, …) for their spacing.
4. **At least 20 products per sheet** for normal names, so pages ≤ ⌈items / 20⌉. Any order of 20 items or fewer (with a short note) fits on one page in both the main and work copies.
5. **Totals and review stay with the products.** `.bottom` and `.items-summary` use `break-before: avoid`, and `.bottom-row` uses `break-inside: avoid`. A page that holds only the totals or the review is forbidden: the last table rows move with them.
6. **Rows never split** (`tr { break-inside: avoid }`). Model codes such as `WD-80` never break at the hyphen (`keepCodesTogether`).
7. **Every page shows** the repeated table header (`thead { display: table-header-group }`) and the footer «order number · k / n» (`pageFooterCss`).
8. **Never drop or shorten information** (names, variants, notes, amounts) to save space.
9. **One pagination logic for all documents.** Any new document goes through `wrapHtmlDocument` plus `renderDocumentPdf`/`htmlToPdf`, and gets a test with 3 / 10 / 15 / 17 / 20 / 25 / 30 / 40 / 62 / 100 items.
10. Keep the approved visual identity: logo, turquoise header and line, orange total, worker checkboxes, final review. Do not redesign without the owner's approval.

## Downloading print documents — a fresh file on every click (mandatory)

These rules exist because a phone (Chrome on Android) once reopened an old prep slip saved in Downloads under the same name, after the layout had already been fixed on the server.

1. **Every click generates a new PDF from the order's current data.** There is no server cache: responses use `Cache-Control: private, no-store` (`renderDocumentPdf`, `src/lib/pdf/pdfResponse.ts`). Never store, pre-generate or memoize a document file.
2. **Every file name is unique.** It holds the order number, the document type and the generation time (Africa/Casablanca), for example `order-TF-2026-0549-bon-20261204-034718.pdf` (main slip), `order-TF-2026-0549-preparation-20261204-034718.pdf` (prep copy) and `order-TF-AB12CD34EF-receipt-20261204-034718.pdf` (receipt) (`uniqueFilename` + `documentStamp`). New documents must pass a typed filename to `renderDocumentPdf`.
3. **Download links never reuse a URL.** Buttons that open a document use `FreshPdfLink` (`src/components/admin/FreshPdfLink.tsx`), which adds `v=<timestamp>` on each click, so the browser cannot reopen an earlier download.
4. **Every file is traceable.** Responses carry `X-Document-Generated-At` and `X-Document-Build` (commit), and the PDF title includes the generation time.
5. These rules never override the paper rules above. Layout, colours and fonts stay as approved.

Tests in `render.test.ts` ("ملف جديد فكل نقرة" and the route tests) enforce these rules.
