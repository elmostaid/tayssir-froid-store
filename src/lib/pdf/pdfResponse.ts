import { NextResponse } from "next/server";
import { htmlToPdf, pdfAssets } from "@/lib/pdf/htmlToPdf";
import { wrapHtmlDocument } from "@/lib/pdf/htmlFallback";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" } as const;

/**
 * يحوّل جسم المستند (HTML) لـPDF حقيقي ويرجّعو. الملف كيتولّد فالذاكرة عند كل
 * طلب، بأحدث بيانات الطلبية، وما كيتحفظ فحتى بلاصة (لا رابط عمومي، لا cache).
 *
 * الاحتياط HTML بقى غير لحالة نادرة: Chromium ما قدرش يقلع (مشكل فالبنية
 * التحتية) — باش ما يبقاش الخدام قدّام خطأ 500 خام.
 */
export async function renderDocumentPdf(args: {
  title: string;
  filename: string;
  /** iconSrc: data: فالـPDF، ولا undefined (الرابط العادي) فالاحتياط HTML. */
  buildBody: (iconSrc: string | undefined) => string;
  /** كيتطبع أسفل كل صفحة مع الترقيم: «TF-2026-0102 · 1 / 3». */
  pageLabel: string;
  logLabel: string;
}): Promise<NextResponse> {
  try {
    const { fontCss, iconDataUri } = pdfAssets();
    const html = wrapHtmlDocument(args.title, args.buildBody(iconDataUri), {
      mode: "pdf",
      fontCss,
      pageLabel: args.pageLabel,
    });
    const pdf = await htmlToPdf(html);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...PRIVATE_HEADERS,
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.length),
        "Content-Disposition": `inline; filename="${args.filename.replace(/[^\w.-]/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error(`${args.logLabel}: فشل توليد PDF، التراجع إلى HTML`, error);
    return new NextResponse(
      wrapHtmlDocument(args.title, args.buildBody(undefined), { mode: "fallback", pageLabel: args.pageLabel }),
      {
        headers: { ...PRIVATE_HEADERS, "Content-Type": "text/html; charset=utf-8" },
      }
    );
  }
}
