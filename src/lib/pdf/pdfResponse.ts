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
/** وقت التوليد بتوقيت المغرب: «20261204-044215» للاسم، و«04/12/2026 04:42» للعنوان. */
export function documentStamp(at: Date = new Date()): { file: string; label: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Casablanca",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value])
  );
  return {
    file: `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}`,
    label: `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`,
  };
}

/** نسخة الكود اللي ولّدات الملف (Vercel كيعطي الـcommit)، باش نعرفو ديما شنو ولّد أي ملف. */
export function documentBuild(): string {
  return (process.env.VERCEL_GIT_COMMIT_SHA ?? "local").slice(0, 7);
}

/**
 * اسم الملف ديما فريد: «order-TF-2026-0549-preparation-20261204-044215.pdf».
 * الهاتف (Chrome على Android) ما يقدرش يفتح ملف قديم بنفس الاسم بلاصة الجديد.
 */
export function uniqueFilename(filename: string, stamp: string): string {
  const safe = filename.replace(/[^\w.-]/g, "_");
  return safe.endsWith(".pdf") ? `${safe.slice(0, -4)}-${stamp}.pdf` : `${safe}-${stamp}`;
}

export async function renderDocumentPdf(args: {
  title: string;
  filename: string;
  /** logoSrc: data: فالـPDF، ولا undefined (الرابط العادي) فالاحتياط HTML. */
  buildBody: (logoSrc: string | undefined) => string;
  /** كيتطبع أسفل كل صفحة مع الترقيم: «TF-2026-0102 · 1 / 3». */
  pageLabel: string;
  logLabel: string;
}): Promise<NextResponse> {
  const stamp = documentStamp();
  const build = documentBuild();
  // العنوان كيولّي «Title» ديال الـPDF (كيبان فبعض القارئات): فيه وقت التوليد.
  const title = `${args.title} · ${stamp.label}`;
  const traceHeaders = { "X-Document-Generated-At": stamp.file, "X-Document-Build": build };
  try {
    const { fontCss, logoDataUri } = pdfAssets();
    const html = wrapHtmlDocument(title, args.buildBody(logoDataUri), {
      mode: "pdf",
      fontCss,
      pageLabel: args.pageLabel,
    });
    const pdf = await htmlToPdf(html);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...PRIVATE_HEADERS,
        ...traceHeaders,
        "Content-Type": "application/pdf",
        "Content-Length": String(pdf.length),
        "Content-Disposition": `inline; filename="${uniqueFilename(args.filename, stamp.file)}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error(`${args.logLabel}: فشل توليد PDF، التراجع إلى HTML`, error);
    return new NextResponse(
      wrapHtmlDocument(title, args.buildBody(undefined), { mode: "fallback", pageLabel: args.pageLabel }),
      {
        headers: { ...PRIVATE_HEADERS, ...traceHeaders, "Content-Type": "text/html; charset=utf-8" },
      }
    );
  }
}
