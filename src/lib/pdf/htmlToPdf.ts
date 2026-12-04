import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Browser } from "puppeteer-core";

/**
 * توليد PDF حقيقي من نفس قالب HTML ديال البون/الوصل، بمحرك Chromium (2026-12-01).
 *
 * ## علاش ماشي @react-pdf/renderer (السبب الجذري، مُشخَّص ومُعاد إنتاجه)
 *
 * 1. مرحلة الترتيب ثنائي الاتجاه فـ`@react-pdf/textkit` (reorderLine) كتفترض
 *    أن كل glyph مربوط بحرف واحد ولا أكثر. الخطوط العربية كتكسر هاد الفرض:
 *    Noto Naskh كيفرّق النقط فـglyphs بلا حروف (codePoints فارغة)، وخطوط
 *    أخرى كتجمع حروف فـglyph واحد (ligature). النتيجة: TypeError «reading
 *    'id'» على كلمات عادية بحال «تبريد» (870 من 950 اسم منتج حقيقي طاحو)،
 *    ولا النقط كتسقط بلا ما يطيح.
 * 2. الخط المستعمل (NotoNaskhArabic woff) ما فيه حتى حرف لاتيني ولا رقم:
 *    الهاتف والمرجع والأثمنة كانو غادي يطلعو مربعات.
 * 3. محرك التخطيط (yoga WASM) كيبقى فاسد من بعد أول انهيار فنفس العملية
 *    («memory access out of bounds»).
 *
 * Chromium كيستعمل HarfBuzz وbidi الكامل ديال المتصفح: العربية متصلة،
 * والعربية/الفرنسية/الأرقام مخلّطين صحاح، وA4، وتقسيم الصفحات مع تكرار رأس
 * الجدول. على Vercel كنستعملو @sparticuz/chromium (مجاني، بلا اشتراك)؛
 * محلياً Chromium ديال Playwright.
 *
 * ## الأمان
 *
 * - المحتوى كيتكتب بـsetContent، والشبكة مسدودة كاملة: أي طلب (صورة، خط،
 *   رابط) كيترفض غير data: — الخطوط والشعار مدمجين فالـHTML.
 * - والو ما كيتحفظ: الملف كيتولّد فالذاكرة وكيتصيفط للي طلبو.
 */

const FONTS_DIR = path.join(process.cwd(), "src/lib/pdf/fonts");
const LOGO_FILE = path.join(process.cwd(), "public/brand/logo-tayssir-froid.png");

let assetsCache: { fontCss: string; logoDataUri: string } | null = null;

/** الخطوط (IBM Plex Sans Arabic، OFL) والشعار الأصلي كـdata: — بلا أي طلب شبكة. */
export function pdfAssets(): { fontCss: string; logoDataUri: string } {
  if (assetsCache) return assetsCache;
  const font = (file: string) => readFileSync(path.join(FONTS_DIR, file)).toString("base64");
  const fontCss = `
    @font-face { font-family: "PdfSans"; font-weight: 400; font-style: normal;
      src: url(data:font/ttf;base64,${font("IBMPlexSansArabic-Regular.ttf")}) format("truetype"); }
    @font-face { font-family: "PdfSans"; font-weight: 700; font-style: normal;
      src: url(data:font/ttf;base64,${font("IBMPlexSansArabic-Bold.ttf")}) format("truetype"); }
  `;
  const logoDataUri = `data:image/png;base64,${readFileSync(LOGO_FILE).toString("base64")}`;
  assetsCache = { fontCss, logoDataUri };
  return assetsCache;
}

const LOCAL_CHROMIUM_CANDIDATES = [
  process.env.PDF_CHROMIUM_PATH,
  "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome",
  "/usr/bin/google-chrome", // GitHub Actions (CI)
  "/usr/bin/chromium",
].filter((p): p is string => typeof p === "string" && p.length > 0);

function onServerless(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

async function launchBrowser(): Promise<Browser> {
  const puppeteer = (await import("puppeteer-core")).default;
  if (onServerless()) {
    const chromium = (await import("@sparticuz/chromium")).default;
    // بلا GPU برمجي (swiftshader): ما محتاجينش WebGL، والإقلاع كيولي أسرع.
    chromium.setGraphicsMode = false;
    return puppeteer.launch({
      args: chromium.args,
      executablePath: await chromium.executablePath(),
      headless: true,
    });
  }
  const executablePath = LOCAL_CHROMIUM_CANDIDATES.find((p) => existsSync(p));
  if (!executablePath) {
    throw new Error("Chromium غير موجود محلياً — حدّد PDF_CHROMIUM_PATH.");
  }
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--font-render-hinting=none"],
  });
}

// متصفح واحد كيتعاود استعمالو بين الطلبات فنفس الدالة الدافية (warm): الإقلاع
// هو الثقيل، والصفحة الجديدة خفيفة.
let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (browserPromise) {
    const browser = await browserPromise.catch(() => null);
    if (browser && browser.connected) return browser;
    browserPromise = null;
  }
  browserPromise = launchBrowser();
  const browser = await browserPromise.catch((error) => {
    browserPromise = null;
    throw error;
  });
  browser.on("disconnected", () => {
    browserPromise = null;
  });
  return browser;
}

/** عدد صفحات PDF من البايتات (كل صفحة كائن «/Type /Page»، والشجرة «/Pages»). */
export function countPdfPages(pdf: Uint8Array): number {
  const text = Buffer.from(pdf).toString("latin1");
  return (text.match(/\/Type\s*\/Page(?![a-z])/g) ?? []).length;
}

/** درجات الكثافة المعرّفة فـSHARED_STYLES (htmlFallback.ts): 0 عادية ← 2 مضغوطة جداً. */
export const DENSITY_LEVELS = [0, 1, 2] as const;

/**
 * استغلال الورقة (قاعدة إلزامية لكل مستند — AGENTS.md): كنطبعو بالكثافة
 * العادية؛ إلى خرج المستند فأكثر من صفحة، كنجربو الدرجات المضغوطة (غير
 * المسافات كتصغر، الخط والمعلومات كيبقاو كاملين) ونختارو أقل عدد صفحات بأقل
 * ضغط. هكا البون اللي كيقرب يدخل فصفحة كيدخل، والحسابات ما كتبقاش وحدها.
 */
export async function htmlToPdfWithInfo(html: string): Promise<{ pdf: Buffer; pages: number; density: number }> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = request.url();
      if (url.startsWith("data:") || url === "about:blank") void request.continue();
      else void request.abort();
    });
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    // الخطوط المدمجة خاصها تكون واجدة قبل الطباعة، وإلا كيطلع خط احتياطي.
    await page.evaluate(() => document.fonts.ready.then(() => document.fonts.size));

    let best: { pdf: Buffer; pages: number; density: number } | null = null;
    for (const density of DENSITY_LEVELS) {
      await page.evaluate((d) => {
        document.documentElement.setAttribute("data-density", String(d));
      }, density);
      const pdf = Buffer.from(
        await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true, timeout: 30_000 })
      );
      const pages = countPdfPages(pdf);
      if (!best || pages < best.pages) best = { pdf, pages, density };
      if (best.pages <= 1) break;
    }
    return best!;
  } finally {
    await page.close().catch(() => {});
  }
}

/** HTML كامل (بخطوطو ولوغو مدمجين) ← PDF A4 حقيقي، بأقل عدد صفحات ممكن. */
export async function htmlToPdf(html: string): Promise<Buffer> {
  return (await htmlToPdfWithInfo(html)).pdf;
}
