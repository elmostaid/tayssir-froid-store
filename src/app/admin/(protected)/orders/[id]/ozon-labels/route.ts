import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/auth/requireAdmin";
import { ozonLabelsUrl, type LabelFormat } from "@/lib/ozon/client";
import { ozonMode } from "@/lib/ozon/config";
import { formatDh } from "@/lib/ozon/codSplit";
import { getActiveShipment } from "@/lib/ozon/shipments";
import { sql } from "@/lib/db";
import { documentBuild, documentStamp, uniqueFilename } from "@/lib/pdf/pdfResponse";
import { fitTicketsTo100mm, mockTicketsSource, TicketPdfError } from "@/lib/ozon/ticketPdf";

export const runtime = "nodejs";

/**
 * طباعة تيكيتات وبون OzonExpress لإرسالية **محفوظة**. لا ينشئ شيئاً: إعادة
 * الطباعة تفتح نفس البون (نفس المرجع) كل مرة.
 *
 * - readonly/live: تحويل إلى PDF OzonExpress (روابطه بمرجع البون، بلا مفتاح).
 * - mock: صفحة تجريبية بنفس المعلومات، موسومة بوضوح «ليست تيكيتات حقيقية».
 * - format=pdf100: ملف PDF واحد للتحميل، صفحة 100×100 مم حقيقية لكل كرطونة،
 *   مصنوع من التيكيت الرسمي نفسه (انظر `ticketPdf.ts`). كيتولّد من جديد فكل نقرة
 *   من نفس البون المحفوظ: لا إعادة إنشاء ولا أي كتابة فقاعدة البيانات.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "غير مصرَّح." }, { status: 401 });

  const { id } = await params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId)) return NextResponse.json({ error: "معرّف طلب غير صالح." }, { status: 400 });

  const mode = ozonMode();
  if (mode === "off") return NextResponse.json({ error: "ربط OzonExpress غير مفعّل." }, { status: 404 });

  const shipment = await getActiveShipment(orderId);
  if (!shipment?.deliveryNoteRef || !shipment.deliveryNoteSaved) {
    return NextResponse.json({ error: "لا بون توصيل محفوظ لهذه الطلبية بعد." }, { status: 404 });
  }
  const raw = new URL(request.url).searchParams.get("format");
  if (raw === "pdf100") return download100(orderId, mode, shipment);
  const format: LabelFormat = raw === "a4" || raw === "standard" ? raw : "10x10";
  const headers = { "Cache-Control": "private, no-store" };

  if (mode !== "mock") {
    return NextResponse.redirect(ozonLabelsUrl(shipment.deliveryNoteRef, format), { status: 302, headers });
  }

  const [s] = await sql<{ receiver: string; phone: string; address: string; order_number: string }[]>`
    select s.receiver, s.phone, s.address, o.order_number
    from public.ozon_shipments s join public.orders o on o.id = s.order_id where s.id = ${shipment.id}
  `;
  const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const title = format === "standard" ? "بون التوصيل" : `تيكيتات ${format === "a4" ? "A4" : "100×100 مم"}`;
  // 10x10: كل تيكيت صفحة 100×100 مم كالتيكيت الرسمي (طابعة التيكيتات).
  const sheet =
    format === "10x10"
      ? `@page{size:100mm 100mm;margin:0}@media print{body{margin:0}h1,button{display:none}.t{box-sizing:border-box;width:100mm;height:100mm;max-width:none;margin:0;border:0;padding:5mm;break-after:page}}`
      : "";
  const tickets = shipment.parcels
    .map(
      (p) => `<div class="t"><p class="w">تجريبي — ليس تيكيت OzonExpress حقيقي</p>
      <p class="c">${esc(p.trackingNumber)}</p><p>${esc(s.receiver)} · ${esc(s.phone)}</p><p>${esc(shipment.cityName)} — ${esc(s.address)}</p>
      <p>كرطونة ${p.seq}/${shipment.parcelCount} · تحصيل <b>${esc(formatDh(p.codCents))}</b></p>${shipment.parcelNote ? `<p>Commentaire: ${esc(shipment.parcelNote)}</p>` : ""}<p class="r">${esc(s.order_number)} · بون ${esc(shipment.deliveryNoteRef!)}</p></div>`,
    )
    .join("");
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} ${esc(s.order_number)} (تجريبي)</title>
<style>body{font-family:system-ui,sans-serif;margin:16px;color:#111}h1{font-size:18px}.t{border:2px dashed #999;padding:10px;margin:10px 0;max-width:10cm}
.c{font:700 18px monospace;direction:ltr;text-align:left}.w{color:#b45309;font-weight:700;font-size:12px}.r{color:#555;font-size:12px}p{margin:4px 0}${sheet}</style></head>
<body><h1>${esc(title)} — ${esc(s.order_number)} (وضع تجريبي)</h1>${tickets}<button onclick="print()">طباعة</button></body></html>`;
  return new NextResponse(html, { status: 200, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}

const SOURCE_TIMEOUT_MS = 20_000;

type ActiveShipment = NonNullable<Awaited<ReturnType<typeof getActiveShipment>>>;

/** التيكيتات الرسمية مصحّحة لـ100×100 مم، ملف واحد باسم الطلبية، للتحميل. */
async function download100(orderId: number, mode: "mock" | "readonly" | "live", shipment: ActiveShipment) {
  const stamp = documentStamp();
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Document-Generated-At": stamp.file,
    "X-Document-Build": documentBuild(),
  };
  const [order] = await sql<{ order_number: string }[]>`select order_number from public.orders where id = ${orderId}`;
  const orderNumber = order?.order_number ?? `order-${orderId}`;
  const officialUrl = ozonLabelsUrl(shipment.deliveryNoteRef!, "10x10");

  try {
    let source: Uint8Array;
    if (mode === "mock") {
      source = await mockTicketsSource(shipment.parcels, shipment.parcelCount);
    } else {
      const res = await fetch(officialUrl, { cache: "no-store", signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
      if (!res.ok) throw new TicketPdfError(`OzonExpress ردّ بـHTTP ${res.status}.`);
      source = new Uint8Array(await res.arrayBuffer());
    }
    const { pdf, pages, nonSquarePages } = await fitTicketsTo100mm(source, `Tickets OzonExpress ${orderNumber} · ${stamp.label}`);
    if (pages !== shipment.parcels.length) {
      // ما كنحيدو والو: كل صفحة رسمية كتبقى. غير كنسجلو باش نراجعو.
      console.warn("ozon-tickets-100: عدد الصفحات ≠ عدد الكرطونات", { orderId, pages, parcels: shipment.parcels.length });
    }
    if (nonSquarePages > 0) {
      console.warn("ozon-tickets-100: الملف الرسمي ماشي مربع (تبدّل شكل OzonExpress؟)", { orderId, nonSquarePages });
    }
    const filename = uniqueFilename(`order-${orderNumber}-tickets-100x100.pdf`, stamp.file);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.byteLength),
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-Content-Type-Options": "nosniff",
        "X-Ticket-Pages": String(pages),
      },
    });
  } catch (error) {
    const reason = error instanceof TicketPdfError ? error.message : "تعذّر الاتصال بـOzonExpress.";
    console.error("ozon-tickets-100: فشل التحضير", { orderId, reason, error: error instanceof TicketPdfError ? undefined : String(error) });
    const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>تيكيتات ${esc(orderNumber)}</title><style>body{font-family:system-ui,sans-serif;margin:24px;color:#111;line-height:1.6}a{display:inline-block;margin-top:12px;padding:12px 18px;border-radius:999px;background:#111;color:#fff;text-decoration:none;font-weight:700}</style></head>
<body><h1 style="font-size:18px">تعذّر تحضير ملف 100×100 للطلبية ${esc(orderNumber)}</h1><p>${esc(reason)} جرّب مرة أخرى بعد لحظة. الشحنة لم تتغيّر.</p>
<a href="${esc(officialUrl)}" target="_blank" rel="noopener noreferrer">فتح الملف الرسمي الأصلي</a></body></html>`;
    return new NextResponse(html, { status: 502, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  }
}
