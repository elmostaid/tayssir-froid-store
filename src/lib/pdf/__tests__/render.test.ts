// @vitest-environment node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";
import { countPdfPages, htmlToPdf, htmlToPdfWithInfo, pdfAssets } from "@/lib/pdf/htmlToPdf";
import { wrapHtmlDocument } from "@/lib/pdf/htmlFallback";
import { buildPickingSlipBodyHtml, type SlipCopy } from "@/lib/pdf/pickingSlipHtml";
import { storeContactFromSettings } from "@/lib/pdf/docParts";
import { CATALOG_LINES, ORDER_549_LINES } from "./catalogFixtures";
import { buildCustomerReceiptBodyHtml } from "@/lib/pdf/customerReceiptHtml";
import { ORDER_STATUS_LABELS } from "@/lib/orders/orderStatus";
import type { AdminOrderDetail, AdminOrderItem } from "@/lib/queries/adminOrders";
import type { OrderSummary } from "@/lib/queries/orders";

/**
 * البون ووصل الزبون كـPDF حقيقي (Chromium) — 2026-12-01.
 *
 * كل ملف كيتقرا بقارئ PDF مستقل (pdfjs-dist ديال Mozilla، ماشي Chromium اللي
 * ولّدو): عدد الصفحات، مقاس A4، والنص المستخرج (العربية كترجع حروف عادية من
 * بعد NFKC، يعني الحروف متصلة ومربوطة بنصها الأصلي، ماشي مربعات).
 *
 * PDF_SAMPLES_DIR=… كيحفظ النماذج باش تتراجع بالعين.
 */

vi.mock("@/lib/auth/requireAdmin", () => ({
  getAdminUser: async () => ({ id: "test", email: "owner@test.local", role: "admin" }),
}));

const A4 = { width: 595.28, height: 841.89 };

async function readPdf(pdf: Buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), useSystemFonts: false });
  const doc = await task.promise;
  const pages: { width: number; height: number; text: string }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { width, height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    pages.push({ width, height, text: logicalText(content.items as TextItem[]) });
  }
  await task.destroy();
  return { pages, text: pages.map((p) => p.text).join("\n") };
}

type TextItem = { str?: string; dir?: string; transform?: number[] };

/**
 * pdfjs كيعطي كل glyph عربي بوحدو بالترتيب البصري. كنرجعو الترتيب المنطقي:
 * كل سطر (نفس y) من اليمين لليسار، والمقاطع اللاتينية/الأرقام من اليسار لليمين.
 */
function logicalText(items: TextItem[]): string {
  const glyphs = items
    .filter((it) => typeof it.str === "string" && it.str.trim() && it.transform)
    .map((it) => {
      const ltr = it.dir === "ltr";
      const str = it.str!.normalize("NFKC");
      return { str, ltr, x: it.transform![4], y: Math.round(it.transform![5]) };
    });
  const lines = new Map<number, typeof glyphs>();
  for (const g of glyphs) lines.set(g.y, [...(lines.get(g.y) ?? []), g]);
  return [...lines.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, line]) => {
      const rtl = [...line].sort((a, b) => b.x - a.x);
      const out: string[] = [];
      for (let i = 0; i < rtl.length; ) {
        let j = i;
        while (j < rtl.length && rtl[j].ltr === rtl[i].ltr) j++;
        const run = rtl.slice(i, j);
        out.push((rtl[i].ltr ? run.reverse() : run).map((g) => g.str).join(" "));
        i = j;
      }
      return out.join(" ");
    })
    .join("\n");
}

/** بلا فراغات: pdfjs كيقسم السطر لقطع، والمقارنة كتكون على تسلسل الحروف. */
// بلا فراغات وبلا حركات (الشدة والفتحة… كيترتبو بشكل مختلف فالاستخراج).
const squash = (s: string) => s.normalize("NFKC").replace(/[\u064B-\u0652\u0640]/g, "").replace(/\s+/g, "");

/**
 * الخط كيربط «حرف + ر» و«حرف + ى/ي» فglyph واحد (rlig — شكل الخط الأصلي، ما
 * كنطفيوهش: تطفيه كيبدّل شكل 536 من 1900 كلمة)، وSkia كيكتب نصو فالملف مقلوب
 * («تحضري»). الشكل المطبوع صحيح؛ غير النص المنسوخ كيتبدل. فالمقارنة كنقبلو
 * الترتيبين لهاد الزوج بالضبط، وكل شي آخر خاصو يكون بالترتيب.
 */
function wordPattern(word: string): RegExp {
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const chars = [...squash(word)];
  // كل الصيغ الممكنة: أي زوج «حرف + ر/ى/ي» يقدر يكون مقلوب (بلا تداخل).
  const forms: string[] = [];
  const walk = (i: number, acc: string) => {
    if (i >= chars.length) return void forms.push(acc);
    const next = chars[i + 1];
    walk(i + 1, acc + esc(chars[i]));
    if ((next === "ر" || next === "ى" || next === "ي") && chars[i] !== next && /[\u0600-\u06FF]/.test(chars[i])) {
      walk(i + 2, acc + esc(next) + esc(chars[i]));
    }
  };
  walk(0, "");
  return new RegExp(forms.join("|"), "u");
}

/**
 * كل كلمة من `needle` كاينة فالنص المستخرج، بحروفها بالترتيب الصحيح. (كلمة
 * بكلمة: خانة فيها جوج سطور كتختلط فالاستخراج مع الخانات اللي حداها.)
 */
function contains(haystack: string, needle: string): boolean {
  const h = squash(haystack);
  return needle
    .normalize("NFKC")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]{2,}/u.test(word))
    .every((word) => wordPattern(word).test(h));
}
const missingWords = (t: string, s: string) =>
  s.normalize("NFKC").split(/\s+/).filter((w) => /[\p{L}\p{N}]{2,}/u.test(w) && !wordPattern(w).test(squash(t)));
const expectHas = (t: string, s: string) => expect(missingWords(t, s), `«${s}» ناقص`).toEqual([]);
const expectHasNot = (t: string, s: string) => expect(contains(t, s), `«${s}» ما خاصوش يكون`).toBe(false);

function saveSample(name: string, pdf: Buffer) {
  const dir = process.env.PDF_SAMPLES_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), pdf);
}

const CONTACT = storeContactFromSettings("+212722083458");

async function slipPdf(order: AdminOrderDetail, items: AdminOrderItem[], copy: SlipCopy = "main") {
  const { fontCss, logoDataUri } = pdfAssets();
  return htmlToPdf(
    wrapHtmlDocument(
      `بون الطلبية ${order.orderNumber}`,
      buildPickingSlipBodyHtml(order, items, { logoSrc: logoDataUri, contact: CONTACT, copy }),
      { mode: "pdf", fontCss, pageLabel: order.orderNumber }
    )
  );
}

const baseOrder: AdminOrderDetail = {
  attributionFirst: null,
  attributionLast: null,
  id: 1,
  orderNumber: "TF-000123",
  publicReference: "TF-AB12CD34EF",
  status: "confirmed",
  customerName: "محمد العلمي",
  customerPhone: "0612345678",
  customerCity: "مراكش",
  customerAddress: "حي المحاميد، زنقة 12 رقم 4",
  customerNotes: null,
  itemsSubtotal: "435.00",
  cartonCount: 1,
  actualDeliveryCost: null,
  deliveryFee: "35.00",
  finalTotal: "470.00",
  source: "website",
  createdAt: "2026-11-30T21:06:00.000Z",
  metaPurchaseAcceptedAt: null,
  metaPurchaseError: null,
  metaPurchaseAttempts: 0,
  metaPurchaseActionSource: null,
  originReference: null,
  adConsent: "unknown",
  adConsentSource: null,
};

function item(i: number, name: string, sku: string, price: number, quantity: number): AdminOrderItem {
  return {
    id: i,
    productId: 100 + i,
    variantId: null,
    productNameSnapshot: name,
    skuSnapshot: sku,
    unitPriceSnapshot: price.toFixed(2),
    quantity,
    lineTotal: (price * quantity).toFixed(2),
    unitLabel: "قطعة",
    lineStatus: "reserved",
    lineStatusReason: null,
    // أثمنة شراء بأرقام مميزة: إلى تسرّبو للملف، الاختبار كيلقاهم.
    purchasePriceSnapshot: "977.31",
    currentPurchasePrice: "988.42",
  };
}

const smallItems = [
  item(1, "غاز تبريد R410A — 11.3 كلغ", "TF-GAZ-410", 95, 3),
  item(2, "Télécommande climatiseur universelle", "TF-AC-021", 40, 2),
  item(3, "كابل نحاس 1/4 (15 متر)", "TF-CU-014", 70, 1),
];

/** طلبية من n منتج من الكتالوج الحقيقي (أسماء طويلة وقصيرة، بعضها بمتغير). */
function catalogOrder(n: number, extra: Partial<AdminOrderDetail> = {}) {
  // أكثر من 62: كنعاودو الكتالوج بـSKU جديد (TF-QA-63…) باش كل منتج يبقى مميز.
  const items = Array.from({ length: n }, (_, i) => {
    const line = CATALOG_LINES[i % CATALOG_LINES.length];
    const sku = i < CATALOG_LINES.length ? line.sku : `TF-QA-${i + 1}`;
    return item(i + 1, line.variant ? `${line.name} — ${line.variant}` : line.name, sku, [12.5, 35, 80, 4, 150, 22][i % 6], [1, 2, 3, 10, 1, 5][i % 6]);
  });
  const subtotal = items.reduce((sum, it) => sum + Number(it.lineTotal), 0);
  return {
    order: { ...baseOrder, itemsSubtotal: subtotal.toFixed(2), deliveryFee: "45.00", finalTotal: (subtotal + 45).toFixed(2), ...extra },
    items,
    subtotal,
  };
}
const mad = (n: number) => new Intl.NumberFormat("ar-MA", { minimumFractionDigits: 2 }).format(n);

/** قواعد استغلال الورقة (AGENTS.md) على PDF مقروء صفحة بصفحة. */
function expectPaperRules(
  pages: { width: number; height: number; text: string }[],
  items: AdminOrderItem[],
  orderNumber: string,
  copy: SlipCopy,
  // أسماء طويلة بزاف (2–3 أسطر للمنتج): الخط ما كيتصغّرش، فقاعدة الـ20 ما كتطبقش.
  { twentyPerPage = true }: { twentyPerPage?: boolean } = {}
) {
  if (twentyPerPage) expect(pages.length, "≥ 20 منتج فالورقة").toBeLessThanOrEqual(Math.max(1, Math.ceil(items.length / 20)));
  const skuPage = new Map<string, number>();
  pages.forEach((p, i) => {
    expect(p.width).toBeCloseTo(A4.width, 0);
    expect(p.height).toBeCloseTo(A4.height, 0);
    const pt = squash(p.text);
    expect(pt, `ترقيم الصفحة ${i + 1}`).toContain(squash(`${orderNumber} · ${i + 1} / ${pages.length}`));
    const onPage = items.filter((it) => pt.includes(squash(it.skuSnapshot)));
    for (const it of onPage) skuPage.set(it.skuSnapshot, i);
    // ما كاينش صفحة فيها غير الحسابات/المراجعة.
    expect(onPage.length, `منتجات فالصفحة ${i + 1}`).toBeGreaterThan(0);
    expectHas(pt, "الكمية"); // رأس الجدول متكرر
    if (twentyPerPage && i < pages.length - 1) expect(onPage.length, `الصفحة ${i + 1} مستغلة`).toBeGreaterThanOrEqual(20);
    const last = i === pages.length - 1;
    expect(contains(pt, "مجموع المنتجات"), `الحسابات فالصفحة الأخيرة فقط (${i + 1})`).toBe(last);
    if (copy === "work") expect(contains(pt, "اسم أو توقيع المجهز")).toBe(last);
  });
  const all = squash(pages.map((p) => p.text).join("\n"));
  for (const it of items) {
    expect(all.split(squash(it.skuSnapshot)).length - 1, `${it.skuSnapshot} مرة وحدة`).toBe(1);
    // السطر كامل فصفحة وحدة: الاسم (والمتغير) فنفس صفحة الـSKU.
    expect(missingWords(pages[skuPage.get(it.skuSnapshot)!].text, it.productNameSnapshot), `${it.skuSnapshot} مقسوم`).toEqual([]);
  }
}

/**
 * نسخة طبق الأصل ديال الطلبية الحقيقية TF-2026-0549 (17 منتج، 38 قطعة): نفس
 * الأسماء والـSKU والكميات والأثمنة، وبيانات الزبون مبدّلة بنص وهمي بنفس الطول.
 */
function order549Replica() {
  const lines: [string, string, number, number][] = ORDER_549_LINES;
  const items = lines.map(([name, sku, price, qty], i) => item(i + 1, name, sku, price, qty));
  const subtotal = items.reduce((sum, it) => sum + Number(it.lineTotal), 0);
  return {
    order: {
      ...baseOrder,
      id: 549,
      orderNumber: "TF-2026-0549",
      customerName: "زبون مخفي ا",
      customerPhone: "06XXXXXXXX",
      customerCity: "مدينة",
      customerAddress: "عنوان م",
      customerNotes: "ملاحظة الزبون مخفية للخصوصية بنفس الطول تقريبا",
      itemsSubtotal: subtotal.toFixed(2),
      deliveryFee: "35.00",
      finalTotal: (subtotal + 35).toFixed(2),
    },
    items,
  };
}

describe("بون الطلبية PDF (الإصلاح الخامس)", () => {
  test("طلبية صغيرة (3): صفحة A4 وحدة، الرأس كامل، المجاميع، وبلا أي معلومة داخلية", async () => {
    saveSample("01-main-3.pdf", await slipPdf(baseOrder, smallItems));
    // نسخة التجهيز فيها كلشي ديال الرئيسية + المراجعة، فكنفحصوها هي.
    const pdf = await slipPdf(baseOrder, smallItems, "work");
    saveSample("01-work-3.pdf", pdf);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    const { pages, text } = await readPdf(pdf);
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBeCloseTo(A4.width, 0);
    expect(pages[0].height).toBeCloseTo(A4.height, 0);

    const t = squash(text);
    for (const s of [
      "بون الطلبية",
      "رقم الطلبية",
      "TF-000123",
      "07 22 08 34 58", // رقم المحل الرسمي (settings)
      "www.tayssirfroid.com",
      "محمد العلمي",
      "0612345678",
      "مراكش",
      "حي المحاميد",
      "TF-GAZ-410",
      "TF-AC-021",
      "TF-CU-014",
      "Télécommande climatiseur universelle",
      "غاز تبريد",
      "11.3 كلغ", // المتغير فعمودو
      "285,00", // 95 × 3
      "435,00", // مجموع المنتجات
      "35,00", // التوصيل
      "470,00", // المبلغ عند الاستلام
      "المراجعة النهائية",
      "تم جمع جميع المنتجات بالكميات المطلوبة",
      "عدد الكرطونات",
      "اسم أو توقيع المجهز",
    ]) {
      expectHas(t, s);
    }
    expect(t).toContain(squash("TF-000123 · 1 / 1")); // ترقيم الصفحات
    for (const s of ["977", "988", "مستند داخلي", ORDER_STATUS_LABELS.confirmed]) expectHasNot(t, s);
    // أول PDF فالملف كيشغّل Chromium من الصفر: ~1 ثانية عادةً، وفوق 5 ثوانٍ
    // تحت ضغط الحزمة الكاملة (171 ملف بالتوازي)، فكان يتجاوز مهلة Vitest
    // الافتراضية ويُقرأ «فشلاً» وهو لم يُكمل. المهلة على قدر الإقلاع البارد؛
    // الفحوص نفسها لم تتغير.
  }, 60_000);

  test("المربعات: واحد لكل منتج + 3 فالمراجعة؛ النسخة النظيفة للزبون بلاهم", () => {
    const work = buildPickingSlipBodyHtml(baseOrder, smallItems, { copy: "work" });
    expect(work.match(/class="box"/g)).toHaveLength(smallItems.length + 3);
    expect(work).toContain("نسخة التجهيز الداخلية");
    const clean = buildPickingSlipBodyHtml(baseOrder, smallItems);
    expect(clean).not.toContain('class="box"');
    expect(clean).not.toContain("المراجعة النهائية");
    expect(clean).toContain("470,00");
    // عمود المتغير كيبان غير إلى كان شي منتج عندو متغير.
    expect(buildPickingSlipBodyHtml(baseOrder, smallItems.slice(1))).not.toContain("المتغير");
  });

  test("الملاحظة: إطار بارز فوق الجدول، كل الأسطر؛ وبلا ملاحظة ما كاينش الإطار", async () => {
    const note = [
      "كروة رقم 12 — المرجع LG-450",
      "Appeler avant la livraison SVP (après 17h)",
      "الباب الخلفي ديال المحل، حدا الفرّان",
      "ما تحطش الكارطونة فالشمس، فيها غاز",
      "Total à encaisser : 470 DH — رقم 2",
      "سطر سادس طويل بزاف باش نتأكدو بلي النص كيتقاد على عرض الخانة بلا ما يخرج من الورقة ولا يتقطع فالوسط، حتى إلى كان فيه كلمات فرنسية بحال entretien et réparation des climatiseurs",
    ].join("\n");
    const pdf = await slipPdf({ ...baseOrder, customerNotes: note }, smallItems);
    saveSample("05-long-note.pdf", pdf);
    const { pages, text } = await readPdf(pdf);
    expect(pages).toHaveLength(1);
    for (const line of note.split("\n")) expectHas(squash(text), line);

    const html = buildPickingSlipBodyHtml({ ...baseOrder, customerNotes: note }, smallItems);
    expect(html.indexOf('class="note-box"')).toBeGreaterThan(-1);
    expect(html.indexOf('class="note-box"')).toBeLessThan(html.indexOf("<table>"));
    expect(buildPickingSlipBodyHtml({ ...baseOrder, customerNotes: "  " }, smallItems)).not.toContain("note-box");
    expect(buildPickingSlipBodyHtml(baseOrder, smallItems)).not.toContain("note-box");
  });

  // ── استغلال الورقة (الإصلاح السادس، قواعد AGENTS.md) ────────────────────
  // نفس القواعد لكل عدد منتجات وفجوج النسخ:
  // - ≥ 20 منتج فالورقة: عدد الصفحات ≤ ⌈n / 20⌉، وكل صفحة غير الأخيرة فيها ≥ 20 منتج.
  // - كل منتج مرة وحدة، وسطرو كامل فصفحة وحدة (الاسم مع الـSKU).
  // - رأس الجدول ورقم الطلبية والترقيم «k / n» فكل صفحة.
  // - ما كاينش صفحة فيها غير الحسابات/المراجعة: كل صفحة فيها منتجات، والحسابات فالأخيرة.
  for (const copy of ["main", "work"] as const) {
    for (const n of [3, 10, 15, 17, 20, 25, 30, 40, 62, 100]) {
      test(`${copy} · ${n} منتج: ≤ ⌈${n}/20⌉ صفحة، بلا سطر مقسوم، بلا صفحة حسابات وحدها، ورأس وترقيم فكل صفحة`, async () => {
        const { order, items, subtotal } = catalogOrder(n, { customerNotes: "اتصل قبل التوصيل من فضلك" });
        const pdf = await slipPdf(order, items, copy);
        saveSample(`${copy}-${n}-items.pdf`, pdf);
        const { pages, text } = await readPdf(pdf);
        expectPaperRules(pages, items, order.orderNumber, copy);
        if (n <= 20) expect(pages).toHaveLength(1);
        const t = squash(text);
        expect(t).toContain(squash(mad(subtotal)));
        expect(t).toContain(squash(mad(subtotal + 45)));
        // النقطتين «:» كيتحركو مع اتجاه الكتابة: «مجموعالقطع:50» ولا «مجموعالقطع50:».
        expect(t).toMatch(new RegExp(`مجموعالقطع:?${items.reduce((s, it) => s + it.quantity, 0)}(?!\\d)`));
        expect(t).not.toContain("977");
        expect(contains(t, "المراجعة النهائية")).toBe(copy === "work");
      });
    }
  }

  test("نسخة طبق الأصل (بيانات زبون مخفية) ديال TF-2026-0549 — 17 منتج / 38 قطعة: البون والتجهيز فصفحة وحدة بكل شي", async () => {
    const { order, items } = order549Replica();
    for (const copy of ["main", "work"] as const) {
      const pdf = await slipPdf(order, items, copy);
      saveSample(`549-replica-${copy}.pdf`, pdf);
      const { pages, text } = await readPdf(pdf);
      expect(pages, copy).toHaveLength(1);
      expectPaperRules(pages, items, order.orderNumber, copy);
      const t = squash(text);
      expect(t).toMatch(/مجموعالقطع:?38(?!\d)/);
      for (const s of ["875,50", "35,00", "910,50", "مكينة الصابون اوتومتيك جميع المقاسات الثمن حسب المقاس", order.customerNotes!]) {
        expectHas(t, s);
      }
      if (copy === "work") for (const s of ["المراجعة النهائية", "عدد الكرطونات", "اسم أو توقيع المجهز"]) expectHas(t, s);
    }
  });

  test("حالات صعبة: أسماء طويلة بزاف، ملاحظة طويلة عربية/فرنسية، بلا ملاحظة، بلا مصاريف توصيل — كل المعلومات كاملة وبنفس القواعد", async () => {
    const longNote = [
      "Appeler avant la livraison SVP, le client travaille jusqu'à 18h — اتصل قبل ما توصل",
      "الباب الخلفي ديال المحل، حدا الفرّان، ما تحطش الكارطونة فالشمس حيت فيها غاز",
      "Vérifier le modèle exact de la carte avant l'emballage (LG / Samsung / Midea)",
    ].join("\n");
    const longName = (i: number) =>
      `كارت إلكترونية أصلية للمكيف الهوائي موديل ${i} مع جهاز التحكم عن بعد وجميع الكابلات — Carte électronique d'origine climatiseur`;
    const cases = [
      { label: "long-names-20", n: 20, note: "اتصل قبل التوصيل", long: true, fee: true },
      { label: "long-note-17", n: 17, note: longNote, long: false, fee: true },
      { label: "no-note-25", n: 25, note: null, long: false, fee: true },
      { label: "no-fee-30", n: 30, note: longNote, long: true, fee: false },
    ];
    for (const c of cases) {
      const built = catalogOrder(c.n, { customerNotes: c.note });
      const items = c.long ? built.items.map((it, i) => ({ ...it, productNameSnapshot: longName(i + 1) })) : built.items;
      const order = c.fee ? built.order : { ...built.order, deliveryFee: null, finalTotal: null };
      for (const copy of ["main", "work"] as const) {
        const pdf = await slipPdf(order, items, copy);
        saveSample(`case-${c.label}-${copy}.pdf`, pdf);
        const { pages, text } = await readPdf(pdf);
        expectPaperRules(pages, items, order.orderNumber, copy, { twentyPerPage: !c.long });
        const t = squash(text);
        // ما كيتحيد ولا كيتقصّر والو: الأسماء والملاحظة كاملين.
        for (const it of items) expectHas(t, it.productNameSnapshot);
        if (c.note) for (const line of c.note.split("\n")) expectHas(t, line);
        else expectHasNot(t, "ملاحظة الزبون");
        if (!c.fee) expectHas(t, "يُحدَّد بعد تأكيد التوصيل");
      }
    }
  });

  test("الكثافة: ما كيتضغط والو إلا إلى كان كيوفّر صفحة، والخط والمربعات بنفس الحجم فكل الدرجات", async () => {
    const { fontCss, logoDataUri } = pdfAssets();
    const doc = (n: number, copy: SlipCopy) => {
      const { order, items } = catalogOrder(n, { customerNotes: "اتصل قبل التوصيل" });
      return wrapHtmlDocument("x", buildPickingSlipBodyHtml(order, items, { logoSrc: logoDataUri, contact: CONTACT, copy }), {
        mode: "pdf",
        fontCss,
        pageLabel: order.orderNumber,
      });
    };
    // صغيرة: الكثافة العادية (والو ما تضغط).
    expect((await htmlToPdfWithInfo(doc(3, "work"))).density).toBe(0);
    // الطلبية اللي كتخرج فجوج صفحات بالعادية كترجع وحدة غير بالمسافات.
    const info549 = await htmlToPdfWithInfo(wrapHtmlDocument("x", buildPickingSlipBodyHtml(order549Replica().order, order549Replica().items, { logoSrc: logoDataUri, contact: CONTACT, copy: "work" }), { mode: "pdf", fontCss, pageLabel: "TF-2026-0549" }));
    expect(info549.pages).toBe(1);
    expect(info549.density).toBeGreaterThan(0);
    // الدرجات كتغيّر غير المسافات: حتى حجم خط ولا مربع ما كيتبدّل.
    const css = doc(3, "work");
    for (const rule of css.match(/:root\[data-density="\d"\][^}]*\}/g) ?? []) {
      expect(rule).not.toMatch(/font-size|--box|width:\s*5/);
    }
    expect(countPdfPages(await htmlToPdf(doc(62, "main")))).toBe(3);
  });

  test("صفحة الطباعة المباشرة: نفس اختيار الكثافة فالمتصفح، والتجهيز ديال 0549 كيطبع فورقة وحدة", async () => {
    const puppeteer = (await import("puppeteer-core")).default;
    const { existsSync } = await import("node:fs");
    const executablePath = [process.env.PDF_CHROMIUM_PATH, "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(
      (p): p is string => !!p && existsSync(p)
    );
    const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      const { fontCss } = pdfAssets();
      const { order, items } = order549Replica();
      const html = wrapHtmlDocument("x", buildPickingSlipBodyHtml(order, items, { contact: CONTACT, copy: "work" }), {
        mode: "print",
        pageLabel: order.orderNumber,
      }).replace("</style>", `${fontCss} body { font-family: "PdfSans"; }</style>`);
      await page.setContent(html, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready.then(() => window.dispatchEvent(new Event("beforeprint"))));
      const density = await page.evaluate(() => document.documentElement.getAttribute("data-density"));
      expect(density).not.toBeNull();
      const pdf = Buffer.from(await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true }));
      saveSample("549-replica-work-direct-print.pdf", pdf);
      expect(countPdfPages(pdf)).toBe(1);
      // زر الطباعة ما كيبانش فالورقة.
      expectHasNot(squash((await readPdf(pdf)).text), "طباعة أو حفظ PDF");
    } finally {
      await browser.close();
    }
  });

  test("المبالغ المسجلة فقط: بلا مصاريف توصيل مسجلة، ما كاينش مبلغ نهائي مفترض", async () => {
    const pdf = await slipPdf({ ...baseOrder, deliveryFee: null, finalTotal: null }, smallItems);
    const t = squash((await readPdf(pdf)).text);
    expectHas(t, "غير محدَّدة بعد");
    expectHas(t, "يُحدَّد بعد تأكيد التوصيل");
    expectHas(t, "435,00");
    expect(t).not.toContain("470,00");
  });

  test("أسماء وعناوين بالعربية والفرنسية", async () => {
    const order = {
      ...baseOrder,
      customerName: "Youssef El Amrani يوسف",
      customerCity: "Casablanca",
      customerAddress: "Rés. Al Andalous, Imm 4, Apt 12 — حي الرياض، قرب مسجد النور",
    };
    const pdf = await slipPdf(order, smallItems);
    saveSample("06-ar-fr.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    for (const s of ["Youssef El Amrani", "يوسف", "Casablanca", "Rés. Al Andalous, Imm 4, Apt 12", "حي الرياض", "مسجد النور"]) {
      expectHas(t, s);
    }
  });

  test("النسخة النظيفة للزبون (PDF)", async () => {
    const { order, items } = catalogOrder(15, { customerNotes: "كروة رقم 12 — المرجع LG-450" });
    const pdf = await slipPdf(order, items, "main");
    saveSample("07-customer-copy-15.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    expectHas(t, "بون الطلبية");
    expectHas(t, "LG-450");
    for (const s of ["المراجعة النهائية", "توقيع المجهز", "977", "مستند داخلي"]) expectHasNot(t, s);
  });
});

describe("وصل الزبون PDF: طلب أولي / مؤكد", () => {
  const lines = smallItems.map((it) => ({
    productNameSnapshot: it.productNameSnapshot,
    skuSnapshot: it.skuSnapshot,
    unitPriceSnapshot: it.unitPriceSnapshot,
    quantity: it.quantity,
    lineTotal: it.lineTotal,
  }));
  const summary = (status: string, deliveryFee: string | null, finalTotal: string | null): OrderSummary => ({
    publicReference: "TF-AB12CD34EF",
    status,
    customerName: "Youssef El Amrani يوسف",
    customerCity: "الدار البيضاء",
    itemsSubtotal: "435.00",
    deliveryFee,
    finalTotal,
    createdAt: baseOrder.createdAt,
  });
  async function receipt(s: OrderSummary) {
    const { fontCss, logoDataUri } = pdfAssets();
    return htmlToPdf(
      wrapHtmlDocument("وصل", buildCustomerReceiptBodyHtml(s, lines, { logoSrc: logoDataUri, contact: CONTACT }), {
        mode: "pdf",
        fontCss,
        pageLabel: s.publicReference,
      })
    );
  }

  test("طلب أولي: غير مجموع المنتجات — حتى إلى كان شي مبلغ توصيل مسجّل، ما كيبانش", async () => {
    const pdf = await receipt(summary("new", "35.00", "470.00"));
    saveSample("08-receipt-preliminary.pdf", pdf);
    const { pages, text } = await readPdf(pdf);
    expect(pages[0].width).toBeCloseTo(A4.width, 0);
    const t = squash(text);
    for (const s of ["طلب أولي", "في انتظار التأكيد", "TF-AB12CD34EF", "يوسف", "الدار البيضاء", "غاز تبريد", "285,00", "435,00", "الدفع عند الاستلام", "www.tayssirfroid.com"]) {
      expectHas(t, s);
    }
    for (const s of ["470,00", "المبلغ الإجمالي", "0612345678", "المحاميد", "977", "988"]) expectHasNot(t, s);
  });

  test("طلب مؤكد: مصاريف التوصيل والمبلغ النهائي المسجلين", async () => {
    const pdf = await receipt(summary("shipped", "35.00", "470.00"));
    saveSample("09-receipt-confirmed.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    for (const s of ["تأكيد الطلب", "435,00", "مصاريف التوصيل", "35,00", "المبلغ الإجمالي عند الاستلام", "470,00"]) expectHas(t, s);
    expectHasNot(t, "طلب أولي");
  });

  test("طلب مؤكد بلا مبلغ مسجّل: ما كيتفترض والو؛ وطلب ملغى عندو عنوانو", () => {
    const html = buildCustomerReceiptBodyHtml(summary("confirmed", null, null), lines);
    expect(html).toContain("غير محدَّدة بعد");
    expect(html).not.toContain("المبلغ الإجمالي");
    expect(buildCustomerReceiptBodyHtml(summary("cancelled", "35.00", "470.00"), lines)).toContain("طلب ملغى");
    expect(buildCustomerReceiptBodyHtml(summary("cancelled", "35.00", "470.00"), lines)).not.toContain("470,00");
  });
});

// ─── المسارات الحقيقية مع القاعدة: أحدث بيانات بعد التعديل ───
const RUN = String(Date.now()).slice(-6);
const SKU = `PDF-${RUN}`;
let productId = 0;
let orderId = 0;
let publicReference = "";

beforeAll(async () => {
  const [category] = await sql<{ id: number }[]>`select id from public.categories order by id limit 1`;
  const [p] = await sql<{ id: number }[]>`
    insert into public.products (category_id, sku, slug, name_ar, unit_label, sale_price, purchase_price,
      stock_quantity, min_order_qty, qty_increment, status)
    values (${category.id}, ${SKU}, ${SKU.toLowerCase()}, 'غاز تبريد للاختبار', 'قطعة', 120, 977.31, 30, 1, 1, 'published')
    returning id
  `;
  productId = p.id;
  const [o] = await sql<{ id: number; public_reference: string }[]>`
    insert into public.orders (customer_name, customer_phone, customer_city, customer_address, customer_notes,
      items_subtotal, delivery_fee, final_total, status, source, idempotency_key, created_at, confirmed_at)
    values ('الاسم القديم', '0611111111', 'فاس', 'العنوان القديم', 'الملاحظة القديمة',
      240, 35, 275, 'confirmed', 'phone_call', ${`pdf-${RUN}`}, '2032-05-01T10:00:00Z', '2032-05-01T10:00:00Z')
    returning id, public_reference
  `;
  orderId = o.id;
  publicReference = o.public_reference;
  await sql`
    insert into public.order_items (order_id, product_id, variant_id, product_name_snapshot, sku_snapshot,
      unit_price_snapshot, quantity, line_total, purchase_price_snapshot, line_status)
    values (${orderId}, ${productId}, null, 'غاز تبريد للاختبار', ${SKU}, 120, 2, 240, 977.31, 'reserved')
  `;
  await sql`
    insert into public.order_status_history (order_id, status, note, changed_by)
    values (${orderId}, 'confirmed', 'ملاحظة داخلية سرية XYZ', 'owner')
  `;
});

afterAll(async () => {
  await sql`delete from public.order_status_history where order_id = ${orderId}`;
  await sql`delete from public.order_items where order_id = ${orderId}`;
  await sql`delete from public.orders where id = ${orderId}`;
  await sql`delete from public.products where id = ${productId}`;
});

describe("ملف جديد فكل نقرة (بلا ملف قديم من ذاكرة الهاتف)", () => {
  test("اسم الملف فيه وقت التوليد بتوقيت المغرب، وكيتبدّل من ثانية لأخرى", async () => {
    const { documentStamp, uniqueFilename } = await import("@/lib/pdf/pdfResponse");
    const at = new Date("2026-12-04T03:42:15Z");
    const a = documentStamp(at);
    // الساعة حسب قاعدة المناطق الزمنية (Africa/Casablanca)، ماشي إزاحة مكتوبة باليد.
    const hh = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Casablanca", hour: "2-digit", hourCycle: "h23" }).format(at);
    expect(a.file).toBe(`20261204-${hh}4215`);
    expect(a.label).toBe(`04/12/2026 ${hh}:42`);
    expect(documentStamp(new Date("2026-12-04T03:42:16Z")).file).not.toBe(a.file);
    expect(uniqueFilename("order-TF-2026-0549-preparation.pdf", a.file)).toBe(`order-TF-2026-0549-preparation-${a.file}.pdf`);
    expect(uniqueFilename("order-TF ب/0549.pdf", a.file)).toBe(`order-TF___0549-${a.file}.pdf`);
  });

  test("زر البون فلوحة الإدارة كيزيد v=<الوقت> للرابط فكل نقرة", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/app/admin/(protected)/orders/[id]/page.tsx", "utf8");
    expect(page.match(/<FreshPdfLink\s+href=\{`\/admin\/orders\/\$\{order\.id\}\/picking-slip\.pdf/g)).toHaveLength(2);
    expect(page).not.toMatch(/<a\s+href=\{`\/admin\/orders\/\$\{order\.id\}\/picking-slip/);
    const link = readFileSync("src/components/admin/FreshPdfLink.tsx", "utf8");
    expect(link).toContain('searchParams.set("v", String(Date.now()))');
  });
});

describe("المسارات (route handlers) مع أحدث البيانات", () => {
  test("بعد تعديل بيانات الزبون والملاحظة: البون الجديد فيه القيم الجديدة فقط", async () => {
    const { updateOrderCustomer } = await import("@/lib/orders/updateOrderCustomer");
    const { updateOrderBonNote } = await import("@/lib/orders/updateOrderBonNote");
    expect(
      await updateOrderCustomer({
        orderId,
        fullName: "Karim Benali كريم",
        phone: "0699887766",
        city: "Tanger",
        address: "Boulevard Mohammed V, n° 8 — الطابق 2",
        actor: "owner@test.local",
      })
    ).toMatchObject({ ok: true });
    expect(
      await updateOrderBonNote({ orderId, note: "السطر الأول الجديد\nLigne 2 : fragile", actor: "owner@test.local" })
    ).toMatchObject({ ok: true });

    const { GET } = await import("@/app/admin/(protected)/orders/[id]/picking-slip.pdf/route");
    const res = await GET(new Request("http://test.local"), { params: Promise.resolve({ id: String(orderId) }) });
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const pdf = Buffer.from(await res.arrayBuffer());
    saveSample("6-edited-order-slip.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    for (const s of ["Karim Benali", "كريم", "0699887766", "Tanger", "Boulevard Mohammed V", "السطر الأول الجديد", "Ligne 2 : fragile", SKU, "240,00", "275,00"]) {
      expectHas(t, s);
    }
    for (const s of ["الاسم", "0611111111", "القديم", "القديمة", "XYZ", "977"]) {
      expectHasNot(t, s);
    }
    // البون الرئيسي (للزبون) بلا المراجعة الداخلية.
    expectHasNot(t, "المراجعة النهائية");

    // ?copy=work: نسخة التجهيز — نفس البيانات + المراجعة النهائية.
    const work = await GET(new Request("http://test.local/x?copy=work"), { params: Promise.resolve({ id: String(orderId) }) });
    expect(work.headers.get("content-type")).toBe("application/pdf");
    // اسم ملف فريد فكل توليد (فيه الوقت بتوقيت المغرب): الهاتف ما يقدرش يفتح
    // ملف قديم بنفس الاسم بلاصة الجديد. والنسخة ووقت التوليد فالرؤوس.
    expect(work.headers.get("content-disposition")).toMatch(/filename="order-[\w-]+-preparation-\d{8}-\d{6}\.pdf"/);
    // البون الرئيسي: رقم الطلبية + النوع «bon» + وقت الإنشاء.
    expect(res.headers.get("content-disposition")).toMatch(/filename="order-[\w-]+-bon-\d{8}-\d{6}\.pdf"/);
    expect(res.headers.get("content-disposition")).not.toContain("preparation");
    expect(work.headers.get("x-document-generated-at")).toMatch(/^\d{8}-\d{6}$/);
    expect(work.headers.get("x-document-build")).toBeTruthy();
    const wt = squash((await readPdf(Buffer.from(await work.arrayBuffer()))).text);
    expectHas(wt, "Karim Benali");
    expectHas(wt, "المراجعة النهائية");
    expectHas(wt, "عدد الكرطونات");
  });

  test("وصل الزبون عبر الرابط العمومي: PDF، أحدث الاسم، وبلا أي معلومة داخلية", async () => {
    const { GET } = await import("@/app/(storefront)/order/[reference]/receipt.pdf/route");
    const res = await GET(new Request("http://test.local"), { params: Promise.resolve({ reference: publicReference }) });
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const pdf = Buffer.from(await res.arrayBuffer());
    saveSample("7-edited-order-receipt.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    // الطلبية مؤكدة ومسجّل فيها التوصيل (35) والمبلغ النهائي (275).
    for (const s of ["Karim Benali", "Tanger", publicReference, "240,00", "تأكيد الطلب", "35,00", "275,00"]) expectHas(t, s);
    for (const s of ["0699887766", "Boulevard", "السطر", "XYZ", "977"]) expectHasNot(t, s);

    const missing = await GET(new Request("http://test.local"), { params: Promise.resolve({ reference: "TF-NOPE000000" }) });
    expect(missing.status).toBe(404);
  });
});
