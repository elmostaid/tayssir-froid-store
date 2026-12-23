import { describe, expect, test, vi, beforeEach } from "vitest";
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees, rgb } from "pdf-lib";
import {
  TICKET_MARGIN_PT,
  TICKET_SIDE_PT,
  TicketPdfError,
  fitTicketsTo100mm,
  looksLikePdf,
  mockTicketsSource,
} from "@/lib/ozon/ticketPdf";
import { extractPdfTextItems } from "@/lib/settlements/pdfText";

/**
 * تيكيتات OzonExpress بمقاس 100×100 مم حقيقي. كل الملفات هنا اصطناعية (بلا
 * بيانات زبناء): صفحة مربعة بلا هامش كالتيكيت الرسمي، ولا ورقة A4.
 */

const SIDE = TICKET_SIDE_PT; // 283.465
const M = TICKET_MARGIN_PT; // 5.669
const EPS = 0.01;

// صورة PNG صغيرة (2×2) — نتحقق أنها تُنقل بايت ببايت (لا إعادة ضغط = لا فقدان جودة).
const PNG_2x2 = new Uint8Array(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64"),
);

/** ملف «تيكيتات» اصطناعي: كتابة فالزوايا الأربع حتى للحافة، صفحة لكل كرطونة. */
async function sourcePdf(opts: { pages: number; size?: [number, number]; rotate?: number; withImage?: boolean }) {
  const [w, h] = opts.size ?? [SIDE, SIDE];
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const png = opts.withImage ? await doc.embedPng(PNG_2x2) : null;
  for (let k = 1; k <= opts.pages; k++) {
    const page = doc.addPage([w, h]);
    page.drawRectangle({ x: 0, y: 0, width: w, height: h, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    page.drawText("TL", { x: 0, y: h - 8, size: 8, font });
    page.drawText("TR", { x: w - 10, y: h - 8, size: 8, font });
    page.drawText("BL", { x: 0, y: 0, size: 8, font });
    page.drawText("BR", { x: w - 10, y: 0, size: 8, font });
    page.drawText(`TRK${String(k).padStart(4, "0")}`, { x: w / 2 - 30, y: h / 2, size: 12, font });
    if (png) page.drawImage(png, { x: 10, y: 10, width: 40, height: 40 });
    if (opts.rotate) page.setRotation(degrees(opts.rotate));
  }
  return doc.save();
}

async function pagesOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => ({ media: p.getMediaBox(), crop: p.getCropBox(), rotation: p.getRotation().angle }));
}

/** مصفوفة الرسم (cm) اللي كتحط الصفحة الرسمية داخل الصفحة 100×100. */
async function placement(bytes: Uint8Array, index = 0) {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPages()[index];
  const contents = page.node.Contents();
  const streams = contents && "asArray" in contents ? (contents.asArray().map((r) => doc.context.lookup(r)) as PDFRawStream[]) : [contents as PDFRawStream];
  const { decodePDFRawStream } = await import("pdf-lib");
  const text = streams.map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString("latin1")).join("\n");
  const cms = [...text.matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm/g)].map((m) => m.slice(1).map(Number));
  // ترجمة ثم سلّم (كما يكتبها pdf-lib)
  const tx = cms.reduce((a, c) => a + c[4], 0);
  const ty = cms.reduce((a, c) => a + c[5], 0);
  const scale = cms.map((c) => c[0]).reduce((a, b) => a * b, 1);
  const scaleY = cms.map((c) => c[3]).reduce((a, b) => a * b, 1);
  return { text, tx, ty, scale, scaleY };
}

describe("تيكيتات 100×100 مم من الملف الرسمي", () => {
  test("تيكيت واحد: صفحة واحدة 100×100 مم بالضبط، والمحتوى كامل داخل هامش 2 مم", async () => {
    const src = await sourcePdf({ pages: 1 });
    const { pdf, pages, nonSquarePages } = await fitTicketsTo100mm(src, "Tickets OzonExpress TF-2026-0001");
    expect(pages).toBe(1);
    expect(nonSquarePages).toBe(0);
    const out = await pagesOf(pdf);
    expect(out).toHaveLength(1);
    expect(out[0].media.width).toBeCloseTo(SIDE, 2);
    expect(out[0].media.height).toBeCloseTo(SIDE, 2);
    expect(out[0].crop).toEqual(out[0].media);
    expect(SIDE).toBeCloseTo((100 / 25.4) * 72, 6);
    expect(M).toBeCloseTo((2 / 25.4) * 72, 6);

    // نفس النسبة فالاتجاهين (لا تمطيط)، وتصغير 96٪ كالنموذج اللي نجح فالطابعة.
    const p = await placement(pdf);
    expect(p.scale).toBeCloseTo(p.scaleY, 9);
    expect(p.scale).toBeCloseTo((SIDE - 2 * M) / SIDE, 6);
    expect(p.scale).toBeCloseTo(0.96, 4);
    expect(p.tx).toBeCloseTo(M, 3);
    expect(p.ty).toBeCloseTo(M, 3);

    // الكتابة فالزوايا الأربع باقية، وكلها داخل الهامش (لا قصّ).
    const items = await extractPdfTextItems(pdf);
    for (const label of ["TL", "TR", "BL", "BR", "TRK0001"]) expect(items.map((i) => i.str)).toContain(label);
    for (const i of items) {
      expect(i.x).toBeGreaterThanOrEqual(M - EPS);
      expect(i.x).toBeLessThanOrEqual(SIDE - M + EPS);
      expect(i.y).toBeGreaterThanOrEqual(M - EPS);
      expect(i.y).toBeLessThanOrEqual(SIDE - M + EPS);
    }
  });

  test.each([2, 3, 5, 10, 30])("%i كرطونات: ملف واحد، صفحة 100×100 مستقلة لكل كرطونة وبنفس الترتيب", async (n) => {
    const src = await sourcePdf({ pages: n });
    const { pdf, pages } = await fitTicketsTo100mm(src, "t");
    expect(pages).toBe(n);
    const out = await pagesOf(pdf);
    expect(out).toHaveLength(n);
    for (const pg of out) {
      expect(pg.media.width).toBeCloseTo(SIDE, 2);
      expect(pg.media.height).toBeCloseTo(SIDE, 2);
    }
    const items = await extractPdfTextItems(pdf);
    for (let k = 1; k <= n; k++) {
      const onPage = items.filter((i) => i.page === k).map((i) => i.str);
      expect(onPage).toContain(`TRK${String(k).padStart(4, "0")}`);
      // كل صفحة فيها تيكيت واحد فقط (لا تداخل بين الملصقات).
      expect(onPage.filter((s) => s.startsWith("TRK"))).toHaveLength(1);
    }
  });

  test("الرسم يبقى متجهياً والصور تُنقل بايت ببايت (لا تحويل لصورة، لا فقدان جودة)", async () => {
    const src = await sourcePdf({ pages: 1, withImage: true });
    const { pdf } = await fitTicketsTo100mm(src, "t");
    const doc = await PDFDocument.load(pdf);
    const xobjects = doc.getPages()[0].node.Resources()!.lookup(PDFName.of("XObject"))!;
    // الصفحة الرسمية محطوطة كـForm XObject (نفس أوامر الرسم والخطوط).
    const forms = doc.context
      .enumerateIndirectObjects()
      .map(([, o]) => o)
      .filter((o): o is PDFRawStream => o instanceof PDFRawStream && String(o.dict.get(PDFName.of("Subtype"))) === "/Form");
    expect(forms.length).toBeGreaterThanOrEqual(1);
    expect(String(xobjects)).toContain("EmbeddedPdfPage");
    // الصورة نفسها: نفس الأبعاد ونفس البايتات المضغوطة.
    const srcDoc = await PDFDocument.load(src);
    const images = (d: PDFDocument) =>
      d.context
        .enumerateIndirectObjects()
        .map(([, o]) => o)
        .filter((o): o is PDFRawStream => o instanceof PDFRawStream && String(o.dict.get(PDFName.of("Subtype"))) === "/Image")
        .map((o) => `${o.dict.get(PDFName.of("Width"))}x${o.dict.get(PDFName.of("Height"))}:${Buffer.from(o.contents).toString("base64")}`)
        .sort();
    expect(images(doc)).toEqual(images(srcDoc));
    expect(images(doc).length).toBeGreaterThan(0);
    // لا صورة جديدة (raster) زادت.
    await expect(placement(pdf)).resolves.toMatchObject({ text: expect.stringContaining(" Do") });
  });

  test("ورقة A4 (عمودية أو أفقية): كتصغّر كاملة وفالوسط، بلا قصّ ولا تمطيط", async () => {
    for (const size of [
      [595.28, 841.89],
      [841.89, 595.28],
    ] as [number, number][]) {
      const src = await sourcePdf({ pages: 2, size });
      const { pdf, pages, nonSquarePages } = await fitTicketsTo100mm(src, "t");
      expect(pages).toBe(2);
      expect(nonSquarePages).toBe(2);
      const out = await pagesOf(pdf);
      expect(out.every((p) => Math.abs(p.media.width - SIDE) < EPS && Math.abs(p.media.height - SIDE) < EPS)).toBe(true);
      const p = await placement(pdf);
      const s = (SIDE - 2 * M) / Math.max(...size);
      expect(p.scale).toBeCloseTo(s, 6);
      expect(p.scaleY).toBeCloseTo(s, 6);
      expect(p.tx).toBeCloseTo((SIDE - size[0] * s) / 2, 3);
      expect(p.ty).toBeCloseTo((SIDE - size[1] * s) / 2, 3);
      const items = await extractPdfTextItems(pdf);
      for (const label of ["TL", "TR", "BL", "BR"]) expect(items.filter((i) => i.str === label)).toHaveLength(2);
    }
  });

  test("صفحة مدوّرة فالملف الرسمي: الصفحة المربعة كتدوّر بحالها (نفس الاتجاه الظاهر)", async () => {
    const src = await sourcePdf({ pages: 1, rotate: 90 });
    const { pdf } = await fitTicketsTo100mm(src, "t");
    const [pg] = await pagesOf(pdf);
    expect(pg.rotation).toBe(90);
    expect(pg.media.width).toBeCloseTo(SIDE, 2);
    expect(pg.media.height).toBeCloseTo(SIDE, 2);
  });

  test("عنوان الملف فيه رقم الطلبية", async () => {
    const { pdf } = await fitTicketsTo100mm(await sourcePdf({ pages: 1 }), "Tickets OzonExpress TF-2026-0694 · 23/12/2026 03:10");
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    expect(doc.getTitle()).toBe("Tickets OzonExpress TF-2026-0694 · 23/12/2026 03:10");
  });

  test("جواب ماشي PDF (صفحة خطأ HTML، فارغ، تالف) ← خطأ واضح، لا ملف مكسور", async () => {
    const html = new TextEncoder().encode("<html><body>Erreur</body></html>");
    expect(looksLikePdf(html)).toBe(false);
    await expect(fitTicketsTo100mm(html, "t")).rejects.toBeInstanceOf(TicketPdfError);
    await expect(fitTicketsTo100mm(new Uint8Array(), "t")).rejects.toBeInstanceOf(TicketPdfError);
    await expect(fitTicketsTo100mm(new TextEncoder().encode("%PDF-1.7\ngarbage"), "t")).rejects.toBeInstanceOf(TicketPdfError);
  });

  test("الوضع التجريبي: صفحة لكل كرطونة، موسومة «TEST»، وتمرّ بنفس التحويل", async () => {
    const src = await mockTicketsSource(
      [1, 2, 3].map((seq) => ({ seq, trackingNumber: `TF20260001G1C${seq}` })),
      3,
    );
    const { pdf, pages } = await fitTicketsTo100mm(src, "t");
    expect(pages).toBe(3);
    const items = await extractPdfTextItems(pdf);
    expect(items.filter((i) => i.str.includes("NOT A REAL OZONEXPRESS TICKET"))).toHaveLength(3);
    expect(items.find((i) => i.page === 3 && i.str === "Carton 3/3")).toBeTruthy();
  });
});

// ───────────────────────── المسار: تحميل بلا أي تعديل ─────────────────────────

const state = vi.hoisted(() => ({
  queries: [] as string[],
  shipment: null as null | Record<string, unknown>,
  mode: "live" as string,
}));

vi.mock("@/lib/auth/requireAdmin", () => ({
  getAdminUser: async () => ({ id: "test", email: "owner@test.local", role: "admin" }),
}));
vi.mock("@/lib/ozon/config", async (orig) => ({ ...(await orig<object>()), ozonMode: () => state.mode }));
vi.mock("@/lib/ozon/shipments", async (orig) => ({
  ...(await orig<object>()),
  getActiveShipment: async () => state.shipment,
}));
vi.mock("@/lib/db", () => ({
  sql: (strings: TemplateStringsArray) => {
    state.queries.push(strings.join("?"));
    return Promise.resolve([{ order_number: "TF-2026-0694" }]);
  },
}));

function fakeShipment(parcels: number) {
  return {
    id: 7,
    orderId: 42,
    deliveryNoteRef: "BL-TEST-0001",
    deliveryNoteSaved: true,
    parcelCount: parcels,
    parcels: Array.from({ length: parcels }, (_, i) => ({ seq: i + 1, trackingNumber: `TF20260694G1C${i + 1}`, codCents: 0 })),
  };
}

async function callRoute(query = "format=pdf100") {
  const { GET } = await import("@/app/admin/(protected)/orders/[id]/ozon-labels/route");
  return GET(new Request(`http://localhost/admin/orders/42/ozon-labels?${query}`), { params: Promise.resolve({ id: "42" }) });
}

describe("زر «تحميل التيكيتات PDF 100×100»", () => {
  beforeEach(() => {
    state.queries = [];
    state.mode = "live";
    vi.unstubAllGlobals();
  });

  test.each([1, 4])("%i كرطونة: يجلب الملف الرسمي بمرجع البون المحفوظ ويرجع PDF واحد باسم الطلبية", async (n) => {
    state.shipment = fakeShipment(n);
    const fetchMock = vi.fn(async () => new Response(Buffer.from(await sourcePdf({ pages: n })), { status: 200, headers: { "Content-Type": "application/pdf" } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://client.ozoneexpress.ma/pdf-delivery-note-tickets-4-4?dn-ref=BL-TEST-0001");
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("X-Document-Generated-At")).toMatch(/^\d{8}-\d{6}$/);
    expect(res.headers.get("X-Document-Build")).toBeTruthy();
    expect(res.headers.get("X-Ticket-Pages")).toBe(String(n));
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="order-TF-2026-0694-tickets-100x100-\d{8}-\d{6}\.pdf"$/);
    const out = await pagesOf(new Uint8Array(await res.arrayBuffer()));
    expect(out).toHaveLength(n);
    for (const p of out) {
      expect(p.media.width).toBeCloseTo(SIDE, 2);
      expect(p.media.height).toBeCloseTo(SIDE, 2);
    }
    // قراءة فقط: لا INSERT/UPDATE/DELETE فقاعدة البيانات، ولا نداء لإنشاء طرد.
    expect(state.queries.every((q) => /^\s*select\b/i.test(q))).toBe(true);
  });

  test("OzonExpress ما جاوبش ← صفحة واضحة فيها رابط الملف الرسمي الأصلي، والشحنة لم تتغيّر", async () => {
    state.shipment = fakeShipment(2);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>maintenance</html>", { status: 200, headers: { "Content-Type": "text/html" } })));
    const res = await callRoute();
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).toContain("فتح الملف الرسمي الأصلي");
    expect(body).toContain("https://client.ozoneexpress.ma/pdf-delivery-note-tickets-4-4?dn-ref=BL-TEST-0001");
    expect(body).toContain("الشحنة لم تتغيّر");
    expect(state.queries.every((q) => /^\s*select\b/i.test(q))).toBe(true);
  });

  test("الملف الرسمي الأصلي يبقى متاحاً (تحويل مباشر لـOzonExpress)", async () => {
    state.shipment = fakeShipment(1);
    const res = await callRoute("format=10x10");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://client.ozoneexpress.ma/pdf-delivery-note-tickets-4-4?dn-ref=BL-TEST-0001");
  });

  test("وضع تجريبي: ملف 100×100 تجريبي بلا أي نداء لـOzonExpress", async () => {
    state.mode = "mock";
    state.shipment = fakeShipment(3);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await callRoute();
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await pagesOf(new Uint8Array(await res.arrayBuffer()))).toHaveLength(3);
  });

  test("بلا بون محفوظ ← 404، لا شيء يُجلب", async () => {
    state.shipment = { ...fakeShipment(1), deliveryNoteSaved: false };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await callRoute();
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
