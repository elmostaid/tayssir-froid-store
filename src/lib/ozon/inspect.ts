import { sql } from "@/lib/db";
import {
  declaredError,
  parseParcelInfo,
  parseTracking,
  type OzonClient,
  type ParcelInfo,
  type RawCall,
  type TrackingEntry,
} from "@/lib/ozon/client";
import { mapOzonStatus, type OzonStatusCategory } from "@/lib/ozon/status";

/**
 * «فحص OzonExpress» — قراءة فقط: معلومات وتتبع طرد واحد برقمه (حتى طرد
 * قديم أُنشئ من لوحة OzonExpress). لا يُنشئ ولا يعدّل شيئاً، لا عندهم ولا
 * عندنا (إلا سطراً في ozon_api_log بلا بيانات زبون).
 *
 * الجواب الخام يُعرض **مقنَّعاً**: الاسم والهاتف والعنوان والملاحظة لا تظهر،
 * وأي رقم طويل (هاتف) داخل نص يُخفى. الغرض معرفة شكل الجواب الحقيقي
 * (المفاتيح ونصوص الحالة) لضبط قراءتنا له — لا عرض بيانات الزبون.
 */

export const TRACKING_INPUT_RE = /^[A-Z0-9-]{4,40}$/;

const PII_KEY_RE = /receiver|destinataire|client|customer|name|nom|phone|tel|gsm|mobile|address|adresse|note|email|cin/i;
/** مفاتيح ليست بيانات زبون رغم الكلمات أعلاه (المدينة، أرقام، تواريخ…). */
const SAFE_KEY_RE = /city|ville|status|statut|tracking|code|ref|date|time|price|prix|id$|^id/i;
const LONG_DIGITS_RE = /\d[\d\s.-]{6,}\d/g;
const NUMERIC_KEY_RE = /tracking|code|ref|date|time|price|prix|^id|id$|city|ville/i;

function maskString(value: string): string {
  const v = value.trim();
  if (!v) return v;
  return `«مخفي، ${[...v].length} حرف»`;
}

/** يُقنّع بيانات الزبون في جواب OzonExpress، ويُبقي البنية والحالات والمبالغ. */
export function maskOzonBody(body: unknown, key = ""): unknown {
  if (Array.isArray(body)) return body.map((v) => maskOzonBody(v, key));
  if (body && typeof body === "object") {
    return Object.fromEntries(Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, maskOzonBody(v, k)]));
  }
  if (typeof body === "string") {
    if (PII_KEY_RE.test(key) && !SAFE_KEY_RE.test(key)) return maskString(body);
    // أرقام التتبع والمراجع والمبالغ والتواريخ تبقى؛ رقم طويل داخل نص آخر (هاتف) يُخفى.
    if (NUMERIC_KEY_RE.test(key)) return body;
    return body.replace(LONG_DIGITS_RE, (m) => (/^\d{4}-\d{2}-\d{2}/.test(m) ? m : "«رقم مخفي»"));
  }
  if (typeof body === "number" && PII_KEY_RE.test(key) && !SAFE_KEY_RE.test(key)) return "«مخفي»";
  return body;
}

export type InspectResult = {
  trackingNumber: string;
  mode: OzonClient["mode"];
  found: "yes" | "no" | "unknown";
  info: ParcelInfo | null;
  tracking: (TrackingEntry & { category: OzonStatusCategory }) | null;
  parcelInfoCall: { httpStatus: number | null; ms: number; note: string | null; shape: unknown };
  trackingCall: { httpStatus: number | null; ms: number; note: string | null; shape: unknown };
};

const describe = (r: RawCall) => r.failure ?? (r.body !== null ? declaredError(r.body) : null);

export async function inspectParcel(trackingNumber: string, client: OzonClient): Promise<InspectResult> {
  const code = trackingNumber.trim().toUpperCase();
  let pi: RawCall;
  let tr: RawCall;
  if (client.rawLookup) {
    ({ parcelInfo: pi, tracking: tr } = await client.rawLookup(code));
  } else {
    // الوهمي: نفس الطرق العادية.
    const t0 = Date.now();
    const info = await client.parcelInfo(code);
    pi = {
      httpStatus: info.httpStatus,
      body: info.kind === "ok" ? { "TRACKING-NUMBER": info.value.trackingNumber, "CITY_NAME": info.value.cityName, PRICE: info.value.price } : null,
      failure: info.kind === "ok" ? null : info.kind === "not_found" ? "غير موجود" : info.message,
      ms: Date.now() - t0,
    };
    const t1 = Date.now();
    const t = await client.tracking([code]);
    tr = { httpStatus: t.httpStatus, body: t.kind === "ok" ? t.value : null, failure: t.kind === "ok" ? null : t.message, ms: Date.now() - t1 };
  }

  const info = pi.body !== null ? parseParcelInfo(pi.body) : null;
  const entries = tr.body !== null ? parseTracking(tr.body, [code]) : {};
  const entry = entries[code] ?? Object.values(entries)[0] ?? null;
  const ok2xx = (r: RawCall) => r.httpStatus !== null && r.httpStatus >= 200 && r.httpStatus < 300;
  const found: InspectResult["found"] = info || entry ? "yes" : ok2xx(pi) || pi.httpStatus === 404 ? "no" : "unknown";

  const result: InspectResult = {
    trackingNumber: code,
    mode: client.mode,
    found,
    info,
    tracking: entry ? { ...entry, category: mapOzonStatus(entry.statusRaw) } : null,
    parcelInfoCall: { httpStatus: pi.httpStatus, ms: pi.ms, note: describe(pi), shape: maskOzonBody(pi.body) },
    trackingCall: { httpStatus: tr.httpStatus, ms: tr.ms, note: describe(tr), shape: maskOzonBody(tr.body) },
  };

  try {
    const outcome = found === "unknown" ? "unknown" : "ok";
    const summary = `فحص ${code.slice(0, 4)}…${code.slice(-3)}: ${found}${entry ? ` · ${entry.statusRaw.slice(0, 60)}` : ""}`;
    await sql`
      insert into public.ozon_api_log (mode, action, http_status, outcome, duration_ms, summary)
      values (${client.mode}, 'inspect-parcel', ${pi.httpStatus}, ${outcome}, ${pi.ms + tr.ms}, ${summary.slice(0, 500)})
    `;
  } catch (error) {
    console.error("ozon_api_log", error);
  }
  return result;
}
