// @vitest-environment node
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sql } from "@/lib/db";
import { htmlToPdf, pdfAssets } from "@/lib/pdf/htmlToPdf";
import { wrapHtmlDocument } from "@/lib/pdf/htmlFallback";
import { buildPickingSlipBodyHtml } from "@/lib/pdf/pickingSlipHtml";
import { buildCustomerReceiptBodyHtml } from "@/lib/pdf/customerReceiptHtml";
import { ORDER_STATUS_LABELS } from "@/lib/orders/orderStatus";
import type { AdminOrderDetail, AdminOrderItem } from "@/lib/queries/adminOrders";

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
const squash = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");

/**
 * الخط كيربط «حرف + ر» و«حرف + ى» فglyph واحد (rlig — شكل الخط الأصلي، ما
 * كنطفيوهش: تطفيه كيبدّل شكل 536 من 1900 كلمة)، وSkia كيكتب نصو فالملف مقلوب
 * («تحضري»). الشكل المطبوع صحيح؛ غير النص المنسوخ كيتبدل. فالمقارنة كنقبلو
 * الترتيبين لهاد الزوج بالضبط، وكل شي آخر خاصو يكون بالترتيب.
 */
function wordPattern(word: string): RegExp {
  const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const chars = [...word];
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const next = chars[i + 1];
    if ((next === "ر" || next === "ى") && chars[i] !== next && /[\u0600-\u06FF]/.test(chars[i])) {
      out += `(?:${esc(chars[i])}${next}|${next}${esc(chars[i])})`;
      i++;
    } else out += esc(chars[i]);
  }
  return new RegExp(out, "u");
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

async function slipPdf(order: AdminOrderDetail, items: AdminOrderItem[]) {
  const { fontCss, logoDataUri } = pdfAssets();
  return htmlToPdf(
    wrapHtmlDocument(`بون تحضير ${order.orderNumber}`, buildPickingSlipBodyHtml(order, items, { logoSrc: logoDataUri }), {
      mode: "pdf",
      fontCss,
    })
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

const NAMES = [
  "غاز تبريد R32 — 9 كلغ",
  "Compresseur Tecumseh AE4440Y",
  "تيليكوموند مكيف Carrier أصلي",
  "Condensateur 35µF 450V",
  "مروحة مكيف داخلية 220V",
  "Thermostat Ranco K50 (réfrigérateur)",
  "أنبوب نحاس 3/8 — لفة 15 م",
  "Détendeur thermostatique Danfoss TN2",
];

const bigItems = Array.from({ length: 62 }, (_, i) =>
  item(i + 1, `${NAMES[i % NAMES.length]} ${i + 1}`, `TF-BIG-${String(i + 1).padStart(3, "0")}`, 10 + i, (i % 4) + 1)
);
const bigSubtotal = bigItems.reduce((s, it) => s + Number(it.lineTotal), 0);

describe("بون التحضير PDF", () => {
  test("طلبية صغيرة: PDF حقيقي A4، فيه كل المعلومات والمجاميع، بلا ثمن الشراء", async () => {
    const pdf = await slipPdf(baseOrder, smallItems);
    saveSample("1-small-slip.pdf", pdf);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    const { pages, text } = await readPdf(pdf);
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBeCloseTo(A4.width, 0);
    expect(pages[0].height).toBeCloseTo(A4.height, 0);

    const t = squash(text);
    for (const s of [
      "بون تحضير الطلب",
      "TF-000123",
      "محمد العلمي",
      "0612345678",
      "مراكش",
      "حي المحاميد",
      ORDER_STATUS_LABELS.confirmed,
      "TF-GAZ-410",
      "TF-AC-021",
      "TF-CU-014",
      "Télécommande climatiseur universelle",
      "غاز تبريد",
      "285,00", // 95 × 3
      "435,00", // مجموع المنتجات
      "35,00", // التوصيل
      "470,00", // المبلغ عند الاستلام
    ]) {
      expectHas(t, s);
    }
    expect(t).not.toContain("977");
    expect(t).not.toContain("988");
  });

  test("أكثر من 50 منتجاً: عدة صفحات، كل المنتجات كاينين، رأس الجدول كيتعاود، والمجموع صحيح", async () => {
    const order = { ...baseOrder, itemsSubtotal: bigSubtotal.toFixed(2), deliveryFee: "60.00", finalTotal: (bigSubtotal + 60).toFixed(2) };
    const pdf = await slipPdf(order, bigItems);
    saveSample("2-62-items-slip.pdf", pdf);

    const { pages, text } = await readPdf(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    for (const p of pages) {
      expect(p.width).toBeCloseTo(A4.width, 0);
      expect(p.height).toBeCloseTo(A4.height, 0);
    }
    const t = squash(text);
    // كل SKU مرة وحدة بالضبط: لا منتج ضاع، ولا سطر تقسم وتعاود.
    for (const it of bigItems) {
      expect(t.split(it.skuSnapshot).length - 1, it.skuSnapshot).toBe(1);
    }
    // رأس الجدول (SKU) فكل صفحة فيها منتجات.
    const pagesWithItems = pages.filter((p) => p.text.includes("TF-BIG-"));
    for (const p of pagesWithItems) expectHas(p.text, "الكمية");
    expect(t).toContain(squash(new Intl.NumberFormat("ar-MA", { minimumFractionDigits: 2 }).format(bigSubtotal)));
    expect(t).toContain(squash(new Intl.NumberFormat("ar-MA", { minimumFractionDigits: 2 }).format(bigSubtotal + 60)));
    expect(t).not.toContain("977");
  });

  test("ملاحظة طويلة بعدة أسطر: كل سطر كيبقى بوحدو، والنص ما كيتقطعش", async () => {
    const note = [
      "كروة رقم 12 — المرجع LG-450",
      "Appeler avant la livraison SVP (après 17h)",
      "الباب الخلفي ديال المحل، حدا الفرّان",
      "ما تحطش الكارطونة فالشمس، فيها غاز ✓",
      "Total à encaisser : 470 DH — رقم 2",
      "سطر سادس طويل بزاف باش نتأكدو بلي النص كيتقاد على عرض الخانة بلا ما يخرج من الورقة ولا يتقطع فالوسط، حتى إلى كان فيه كلمات فرنسية بحال entretien et réparation des climatiseurs",
    ].join("\n");
    const pdf = await slipPdf({ ...baseOrder, customerNotes: note }, smallItems);
    saveSample("3-long-note-slip.pdf", pdf);

    const { text } = await readPdf(pdf);
    const t = squash(text);
    for (const line of note.split("\n")) {
      expectHas(t, line);
    }
    // كل سطر بدا فسطر جديد فالملف: الأسطر ما تجمعوش فسطر واحد.
    const html = buildPickingSlipBodyHtml({ ...baseOrder, customerNotes: note }, smallItems);
    expect(html).toContain('class="field multiline"');
  });

  test("أسماء وعناوين بالعربية والفرنسية", async () => {
    const order = {
      ...baseOrder,
      customerName: "Youssef El Amrani يوسف",
      customerCity: "Casablanca",
      customerAddress: "Rés. Al Andalous, Imm 4, Apt 12 — حي الرياض، قرب مسجد النور",
    };
    const pdf = await slipPdf(order, smallItems);
    saveSample("4-ar-fr-slip.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    for (const s of ["Youssef El Amrani", "يوسف", "Casablanca", "Rés. Al Andalous, Imm 4, Apt 12", "حي الرياض", "مسجد النور"]) {
      expectHas(t, s);
    }
  });
});

describe("وصل الزبون PDF", () => {
  test("بلا هاتف، بلا عنوان، بلا ملاحظة، بلا ثمن الشراء — غير المعلومات ديال الزبون", async () => {
    const { fontCss, logoDataUri } = pdfAssets();
    const summary = {
      publicReference: "TF-AB12CD34EF",
      status: "new",
      customerName: "Youssef El Amrani يوسف",
      customerCity: "الدار البيضاء",
      itemsSubtotal: "435.00",
      createdAt: baseOrder.createdAt,
    };
    const lines = smallItems.map((it) => ({
      productNameSnapshot: it.productNameSnapshot,
      skuSnapshot: it.skuSnapshot,
      unitPriceSnapshot: it.unitPriceSnapshot,
      quantity: it.quantity,
      lineTotal: it.lineTotal,
    }));
    const pdf = await htmlToPdf(
      wrapHtmlDocument("وصل", buildCustomerReceiptBodyHtml(summary as never, lines as never, { logoSrc: logoDataUri }), {
        mode: "pdf",
        fontCss,
      })
    );
    saveSample("5-receipt.pdf", pdf);
    const { pages, text } = await readPdf(pdf);
    expect(pages[0].width).toBeCloseTo(A4.width, 0);
    const t = squash(text);
    for (const s of ["تأكيد الطلب", "TF-AB12CD34EF", "يوسف", "الدار البيضاء", "غاز تبريد", "285,00", "435,00", "الدفع عند الاستلام"]) {
      expectHas(t, s);
    }
    for (const s of ["0612345678", "المحاميد", "977", "988"]) expectHasNot(t, s);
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
  });

  test("وصل الزبون عبر الرابط العمومي: PDF، أحدث الاسم، وبلا أي معلومة داخلية", async () => {
    const { GET } = await import("@/app/(storefront)/order/[reference]/receipt.pdf/route");
    const res = await GET(new Request("http://test.local"), { params: Promise.resolve({ reference: publicReference }) });
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const pdf = Buffer.from(await res.arrayBuffer());
    saveSample("7-edited-order-receipt.pdf", pdf);
    const t = squash((await readPdf(pdf)).text);
    for (const s of ["Karim Benali", "Tanger", publicReference, "240,00"]) expectHas(t, s);
    for (const s of ["0699887766", "Boulevard", "السطر", "XYZ", "977"]) expectHasNot(t, s);

    const missing = await GET(new Request("http://test.local"), { params: Promise.resolve({ reference: "TF-NOPE000000" }) });
    expect(missing.status).toBe(404);
  });
});
