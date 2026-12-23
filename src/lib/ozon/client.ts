import type { OzonCredentials } from "@/lib/ozon/config";

/**
 * عميل OzonExpress — حسب «Documentation API» في لوحة العميل (21 ديسمبر 2026):
 *
 *   POST https://api.ozonexpress.ma/customers/{ID}/{KEY}/add-parcel        (form-data)
 *   POST …/parcel-info            tracking-number
 *   POST …/tracking               tracking-number، أو JSON {"tracking-number": [..]}
 *   POST …/add-delivery-note      ← {"ref": …}
 *   POST …/add-parcel-to-delivery-note   Ref، Codes[]
 *   POST …/save-delivery-note     Ref
 *   PDF  https://client.ozoneexpress.ma/pdf-delivery-note?dn-ref=…
 *        …/pdf-delivery-note-tickets?dn-ref=…        (A4)
 *        …/pdf-delivery-note-tickets-4-4?dn-ref=…    (10×10)
 *   GET  https://api.ozonexpress.ma/cities           (عام)
 *
 * **المفتاح داخل رابط النداء** (لا في header): لا نكتب الرابط أبداً في سجل
 * أو رسالة خطأ، وكل نص راجع يُنقّى منه (redact).
 *
 * ثلاث نتائج فقط، والأمان في الثالثة:
 *   ok        جواب صريح بالنجاح.
 *   rejected  رفض صريح (HTTP 4xx أو خطأ معلن) — OzonExpress لم تُنشئ شيئاً.
 *   unknown   كل ما عدا ذلك (انقطاع، مهلة، 5xx، جواب غير مفهوم): **قد يكون
 *             أُنشئ** — لا إعادة قبل التحقق بـparcel-info.
 */

export type CallResult<T> =
  | { kind: "ok"; value: T; httpStatus: number | null }
  | { kind: "rejected"; message: string; httpStatus: number | null }
  | { kind: "unknown"; message: string; httpStatus: number | null };

export type AddParcelInput = {
  trackingNumber: string;
  receiver: string;
  phone: string;
  cityId: number;
  address: string;
  note: string;
  price: number;
  declaredValue: number | null;
  nature: string;
  stock: 0 | 1;
  open: 1 | 2;
  fragile: 0 | 1;
  replace: 0 | 1;
};

export type ParcelInfo = {
  trackingNumber: string;
  cityId: number | null;
  cityName: string | null;
  price: number | null;
  deliveredPrice: number | null;
  returnedPrice: number | null;
  refusedPrice: number | null;
};

export type TrackingEntry = { statusRaw: string; at: string | null };

export type OzonCityRow = {
  id: number;
  ref: string | null;
  name: string;
  deliveredPrice: number;
  refusedPrice: number;
  returnedPrice: number;
};

export type LabelFormat = "standard" | "a4" | "10x10";

export interface OzonClient {
  readonly mode: "mock" | "readonly" | "live";
  cities(): Promise<CallResult<OzonCityRow[]>>;
  addParcel(input: AddParcelInput): Promise<CallResult<ParcelInfo>>;
  /** not_found = جواب **صريح** بأن الطرد غير موجود. غير ذلك unknown. */
  parcelInfo(trackingNumber: string): Promise<CallResult<ParcelInfo> | { kind: "not_found"; httpStatus: number | null }>;
  tracking(trackingNumbers: string[]): Promise<CallResult<Record<string, TrackingEntry>>>;
  addDeliveryNote(): Promise<CallResult<{ ref: string }>>;
  addParcelsToDeliveryNote(ref: string, codes: string[]): Promise<CallResult<null>>;
  saveDeliveryNote(ref: string): Promise<CallResult<null>>;
  /**
   * قراءة فقط، للفحص: جواب parcel-info وtracking الخام (المفتاح محذوف منه)
   * لطرد واحد. للعميل الحقيقي وحده — الوهمي لا يحتاجه.
   */
  rawLookup?(trackingNumber: string): Promise<{ parcelInfo: RawCall; tracking: RawCall }>;
}

export type RawCall = { httpStatus: number | null; body: unknown; failure: string | null; ms: number };

const API = "https://api.ozonexpress.ma";
const PDF_BASE = "https://client.ozoneexpress.ma";
const CALL_TIMEOUT_MS = 8_000;

/** روابط PDF البون والتيكيتات — بلا مفتاح، بمرجع البون فقط. إعادة الطباعة = نفس الرابط. */
export function ozonLabelsUrl(ref: string, format: LabelFormat): string {
  const path =
    format === "standard"
      ? "pdf-delivery-note"
      : format === "a4"
        ? "pdf-delivery-note-tickets"
        : "pdf-delivery-note-tickets-4-4";
  return `${PDF_BASE}/${path}?dn-ref=${encodeURIComponent(ref)}`;
}

// ───────────────────────── قراءة الأجوبة (خالصة، مُختبَرة) ─────────────────────────

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

function pick(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (k in obj) return obj[k];
  const lower = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) if (k.toLowerCase() in lower) return lower[k.toLowerCase()];
  return undefined;
}

const trackingOf = (o: Record<string, unknown>) => str(pick(o, "TRACKING-NUMBER", "tracking-number", "tracking_number"));

/** أول كائن (بعمق محدود) فيه رقم تتبع. */
function findParcelNode(node: unknown, depth = 0): Record<string, unknown> | null {
  if (!node || typeof node !== "object" || Array.isArray(node) || depth > 4) return null;
  const obj = node as Record<string, unknown>;
  if (trackingOf(obj)) return obj;
  for (const v of Object.values(obj)) {
    const hit = findParcelNode(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * جواب add-parcel / parcel-info. الشكل الحقيقي (مُتحقَّق منه على طرد حقيقي، 22/12/2026):
 * {"CHECK_API": {...}, "PARCEL-INFO": {"RESULT": "SUCCESS", "INFOS": {"TRACKING-NUMBER": "...",
 *  "CITY_ID": "211", "CITY_NAME": "...", "PRICE": "1400", "DELIVERED-PRICE": "35", ...}}}
 */
export function parseParcelInfo(body: unknown): ParcelInfo | null {
  const obj = findParcelNode(body);
  if (!obj) return null;
  const trackingNumber = trackingOf(obj);
  if (!trackingNumber) return null;
  return {
    trackingNumber,
    cityId: num(pick(obj, "CITY_ID", "CITY-ID")),
    cityName: str(pick(obj, "CITY_NAME", "CITY-NAME")),
    price: num(pick(obj, "PRICE")),
    deliveredPrice: num(pick(obj, "DELIVERED-PRICE", "DELIVERED_PRICE")),
    returnedPrice: num(pick(obj, "RETURNED-PRICE", "RETURNED_PRICE")),
    refusedPrice: num(pick(obj, "REFUSED-PRICE", "REFUSED_PRICE")),
  };
}

/** رسالة خطأ **معلنة** في الجواب، إن وُجدت. */
export function declaredError(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const flat = JSON.stringify(body);
  const obj = body as Record<string, unknown>;
  const result = str(pick(obj, "RESULT", "result", "status"));
  const message = str(pick(obj, "MESSAGE", "message", "error", "ERROR", "msg"));
  if (result && /^(error|erreur|ko|fail(ed)?)$/i.test(result)) return message ?? result;
  if (pick(obj, "error", "ERROR") !== undefined) return message ?? "خطأ من OzonExpress";
  // مغلَّف: {"ADD-PARCEL": {"RESULT": "ERROR", "MESSAGE": "..."}}
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner = declaredError(v);
      if (inner) return inner;
    }
  }
  return /"(result|status)"\s*:\s*"(error|erreur)"/i.test(flat) ? "خطأ من OzonExpress" : null;
}

// «Invalid Tracking Number» هو جواب parcel-info الحقيقي لرقم غير موجود.
// «Invalid API Key» أو «Invalid Customer» ليسا «غير موجود»: يبقيان unknown (لا إعادة إرسال).
const NOT_FOUND_RE = /introuvable|not found|n'existe|inexistant|aucun colis|no parcel|invalide? tracking|tracking (number )?invalide?/i;

/**
 * جواب التتبع. الشكل الحقيقي (مُتحقَّق منه، 22/12/2026):
 * {"CHECK_API": {...}, "MODE": "MULTI", "RESULT": "SUCCESS",
 *  "TRACKING-LIST": {"<code>": {"RESULT": "SUCCESS", "STATUT": "Livré", "TIME": "1793045812", "TIME_STR": "2026-10-26 20:16"}}}
 * رقم غير موجود: {"<code>": {"RESULT": "ERROR", "MESSAGE": "Tracking number not found"}} — يُهمل (لا معلومة).
 * نقبل أيضاً أشكالاً قريبة (قائمة، تاريخ HISTORY). أي شكل آخر = لا معلومة، لا خطأ.
 */
export function parseTracking(body: unknown, asked: string[]): Record<string, TrackingEntry> {
  const out: Record<string, TrackingEntry> = {};
  const take = (code: string | null, node: unknown) => {
    if (!code || out[code] || !node || typeof node !== "object" || Array.isArray(node)) return;
    const o = node as Record<string, unknown>;
    const result = str(pick(o, "RESULT", "result"));
    if (result && /^(error|erreur|ko)$/i.test(result)) return;
    let status = str(pick(o, "STATUT", "LAST_TRACKING", "LAST-TRACKING", "STATUS", "status", "statut", "last_status"));
    let at = str(pick(o, "TIME_STR", "DATE", "date", "updated_at")) ?? epochToIso(pick(o, "TIME", "time"));
    if (!status) {
      const history = pick(o, "HISTORY", "history", "TRACKING", "tracking");
      if (Array.isArray(history) && history.length > 0) {
        const last = history[history.length - 1] as Record<string, unknown>;
        if (last && typeof last === "object") {
          status = str(pick(last, "STATUT", "STATUS", "status", "statut", "comment"));
          at = at ?? str(pick(last, "TIME_STR", "DATE", "date")) ?? epochToIso(pick(last, "TIME", "time"));
        }
      }
    }
    if (status) out[code] = { statusRaw: status.slice(0, 120), at };
  };
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === "object" && !Array.isArray(item)) take(trackingOf(item as Record<string, unknown>), item);
      }
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const code of asked) if (code in obj) take(code, obj[code]);
    const single = trackingOf(obj);
    if (single) take(single, obj);
    for (const v of Object.values(obj)) walk(v, depth + 1);
  };
  walk(body, 0);
  return out;
}

function epochToIso(v: unknown): string | null {
  const n = num(v);
  if (n === null || n < 1_000_000_000 || n > 10_000_000_000) return null;
  return new Date(n * 1000).toISOString();
}

const REF_KEY_RE = /^(ref|dn[-_ ]?ref|delivery[-_ ]?note[-_ ]?ref|bl[-_ ]?ref|reference|ref[-_ ]?bl)$/i;
const REF_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_.\/-]{1,79}$/;

/**
 * مرجع البون من جواب add-delivery-note. الوثائق تقول {"ref": …}، والأجوبة الحقيقية
 * مغلَّفة عادةً ({"CHECK_API": …, "ADD-DELIVERY-NOTE": {"RESULT": "SUCCESS", "REF": …}}).
 * نبحث عن مفتاح مرجع بأي عمق محدود؛ وإن كان الجواب نصاً مجرداً، نقبله فقط إن كان رمزاً واحداً.
 */
export function parseDeliveryNoteRef(body: unknown, text = ""): string | null {
  const walk = (node: unknown, depth: number): string | null => {
    if (!node || typeof node !== "object" || depth > 4) return null;
    if (Array.isArray(node)) {
      for (const v of node) {
        const hit = walk(v, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if (REF_KEY_RE.test(k)) {
        const val = str(v);
        if (val && REF_VALUE_RE.test(val)) return val;
      }
    }
    for (const v of Object.values(obj)) {
      const hit = walk(v, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  if (body !== null && body !== undefined) {
    if (typeof body === "string" || typeof body === "number") {
      const val = String(body).trim();
      return REF_VALUE_RE.test(val) ? val : null;
    }
    return walk(body, 0);
  }
  const t = text.trim().replace(/^"|"$/g, "");
  return t && REF_VALUE_RE.test(t) ? t : null;
}

/** شكل مختصر للجواب للسجل (أجوبة البون فقط: لا بيانات زبون فيها). */
export function responseShape(body: unknown, text = ""): string {
  const raw = body !== null && body !== undefined ? JSON.stringify(body) : text.trim() ? `نص: ${text.trim()}` : "فارغ";
  return raw.replace(/\s+/g, " ").slice(0, 240);
}

export function parseCities(body: unknown): OzonCityRow[] | null {
  const root = body && typeof body === "object" ? (pick(body as Record<string, unknown>, "CITIES", "cities") ?? body) : null;
  if (!root || typeof root !== "object") return null;
  const rows: OzonCityRow[] = [];
  for (const v of Object.values(root as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const id = num(pick(o, "ID", "id"));
    const name = str(pick(o, "NAME", "name"));
    const delivered = num(pick(o, "DELIVERED-PRICE", "DELIVERED_PRICE"));
    if (!id || !name || delivered === null) continue;
    rows.push({
      id,
      ref: str(pick(o, "REF", "ref")),
      name: name.slice(0, 160),
      deliveredPrice: delivered,
      refusedPrice: num(pick(o, "REFUSED-PRICE", "REFUSED_PRICE")) ?? 0,
      returnedPrice: num(pick(o, "RETURNED-PRICE", "RETURNED_PRICE")) ?? 0,
    });
  }
  return rows.length > 0 ? rows : null;
}

// ───────────────────────── العميل الحقيقي (HTTP) ─────────────────────────

export function createHttpOzonClient(credentials: OzonCredentials, mode: "readonly" | "live"): OzonClient {
  const base = `${API}/customers/${encodeURIComponent(credentials.customerId)}/${encodeURIComponent(credentials.apiKey)}`;
  const redact = (text: string) =>
    text.split(credentials.apiKey).join("***").split(encodeURIComponent(credentials.apiKey)).join("***");

  async function post(path: string, form: Record<string, string | string[]> | null, json?: unknown) {
    let response: Response;
    try {
      const init: RequestInit = { method: "POST", signal: AbortSignal.timeout(CALL_TIMEOUT_MS), cache: "no-store" };
      if (json !== undefined) {
        init.headers = { "content-type": "application/json" };
        init.body = JSON.stringify(json);
      } else if (form) {
        const fd = new FormData();
        for (const [k, v] of Object.entries(form)) {
          if (Array.isArray(v)) v.forEach((item, i) => fd.append(`${k}[${i}]`, item));
          else fd.append(k, v);
        }
        init.body = fd;
      }
      response = await fetch(`${base}/${path}`, init);
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      return { status: null as number | null, body: null as unknown, text: "", failure: name === "TimeoutError" ? "انتهت المهلة دون جواب" : "تعذّر الاتصال" };
    }
    const text = await response.text().catch(() => "");
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body, text: redact(text), failure: body === null ? redact(`جواب غير مفهوم (HTTP ${response.status})`) : null };
  }

  function classify<T>(r: Awaited<ReturnType<typeof post>>, parse: (b: unknown) => T | null): CallResult<T> {
    const declared = r.body !== null ? declaredError(r.body) : null;
    if (r.status !== null && r.status >= 400 && r.status < 500) {
      return { kind: "rejected", message: redact(declared ?? `رفض OzonExpress (HTTP ${r.status})`), httpStatus: r.status };
    }
    if (r.status !== null && r.status >= 200 && r.status < 300 && r.body !== null) {
      const value = parse(r.body);
      if (value !== null) return { kind: "ok", value, httpStatus: r.status };
      if (declared) return { kind: "rejected", message: redact(declared), httpStatus: r.status };
    }
    return { kind: "unknown", message: redact(r.failure ?? declared ?? `جواب غير مفهوم (HTTP ${r.status})`), httpStatus: r.status };
  }

  /** عمليات بلا جواب موثَّق: 2xx بلا خطأ معلن = تمّت. */
  /** شكل الجواب للسجل حين لا يُفهم (أجوبة البون لا تحمل بيانات زبون). */
  const withShape = <T,>(res: CallResult<T>, r: Awaited<ReturnType<typeof post>>): CallResult<T> =>
    res.kind === "ok" ? res : { ...res, message: redact(`${res.message} · الجواب: ${responseShape(r.body, r.text)}`).slice(0, 480) };

  function classifyAck(r: Awaited<ReturnType<typeof post>>): CallResult<null> {
    const declared = r.body !== null ? declaredError(r.body) : null;
    if (r.status !== null && r.status >= 400 && r.status < 500) {
      return { kind: "rejected", message: redact(declared ?? `رفض OzonExpress (HTTP ${r.status})`), httpStatus: r.status };
    }
    if (declared) return { kind: "rejected", message: redact(declared), httpStatus: r.status };
    if (r.status !== null && r.status >= 200 && r.status < 300) return { kind: "ok", value: null, httpStatus: r.status };
    return { kind: "unknown", message: redact(r.failure ?? `جواب غير مفهوم (HTTP ${r.status})`), httpStatus: r.status };
  }

  const readOnlyRefusal = <T,>(): CallResult<T> => ({
    kind: "rejected",
    message: "الإنشاء معطّل في وضع القراءة فقط (OZON_MODE).",
    httpStatus: null,
  });

  return {
    mode,
    async cities() {
      try {
        const res = await fetch(`${API}/cities`, { signal: AbortSignal.timeout(CALL_TIMEOUT_MS), cache: "no-store" });
        const body = await res.json().catch(() => null);
        const rows = res.ok ? parseCities(body) : null;
        return rows ? { kind: "ok", value: rows, httpStatus: res.status } : { kind: "unknown", message: "قائمة المدن غير مفهومة", httpStatus: res.status };
      } catch {
        return { kind: "unknown", message: "تعذّر جلب المدن", httpStatus: null };
      }
    },
    async addParcel(input) {
      if (mode !== "live") return readOnlyRefusal();
      const form: Record<string, string> = {
        "tracking-number": input.trackingNumber,
        "parcel-receiver": input.receiver,
        "parcel-phone": input.phone,
        "parcel-city": String(input.cityId),
        "parcel-address": input.address,
        "parcel-note": input.note,
        "parcel-price": input.price.toFixed(2),
        "parcel-nature": input.nature,
        "parcel-stock": String(input.stock),
        "parcel-open": String(input.open),
        "parcel-fragile": String(input.fragile),
        "parcel-replace": String(input.replace),
      };
      if (input.declaredValue !== null) form["parcel-declared-value"] = input.declaredValue.toFixed(2);
      const r = await post("add-parcel", form);
      const result = classify(r, parseParcelInfo);
      // جواب فيه خطأ معلن ليس نجاحاً، حتى لو أعاد رقم التتبع (الأجوبة الحقيقية مغلَّفة بعدة مستويات).
      const declared = r.body !== null ? declaredError(r.body) : null;
      if (result.kind === "ok" && declared) return { kind: "rejected", message: redact(declared), httpStatus: r.status };
      return result;
    },
    async parcelInfo(trackingNumber) {
      const r = await post("parcel-info", { "tracking-number": trackingNumber });
      const result = classify(r, parseParcelInfo);
      if (result.kind === "ok") return result;
      const declared = r.body !== null ? declaredError(r.body) : null;
      if (r.status === 404 || (declared && NOT_FOUND_RE.test(declared))) return { kind: "not_found", httpStatus: r.status };
      return result.kind === "rejected" ? { kind: "unknown", message: result.message, httpStatus: result.httpStatus } : result;
    },
    async tracking(codes) {
      const r = await post("tracking", null, { "tracking-number": codes });
      return classify(r, (b) => parseTracking(b, codes));
    },
    async addDeliveryNote() {
      if (mode !== "live") return readOnlyRefusal();
      const r = await post("add-delivery-note", null);
      // المرجع قد يكون مغلَّفاً بعدة مستويات (كأجوبة parcel-info/tracking الحقيقية) أو نصاً.
      const ref = r.status !== null && r.status >= 200 && r.status < 300 ? parseDeliveryNoteRef(r.body, r.text) : null;
      const declared = r.body !== null ? declaredError(r.body) : null;
      if (ref && !declared) return { kind: "ok", value: { ref }, httpStatus: r.status };
      return withShape(classify<{ ref: string }>(r, () => null), r);
    },
    async addParcelsToDeliveryNote(ref, codes) {
      if (mode !== "live") return readOnlyRefusal();
      const r = await post("add-parcel-to-delivery-note", { Ref: ref, Codes: codes });
      return withShape(classifyAck(r), r);
    },
    async saveDeliveryNote(ref) {
      if (mode !== "live") return readOnlyRefusal();
      const r = await post("save-delivery-note", { Ref: ref });
      return withShape(classifyAck(r), r);
    },
    async rawLookup(trackingNumber) {
      // المفتاح لا يخرج أبداً: الجواب يُنقّى منه كنص قبل أن يُعاد.
      const clean = (body: unknown) => (body === null ? null : (JSON.parse(redact(JSON.stringify(body))) as unknown));
      const call = async (path: string, form: Record<string, string> | null, json?: unknown): Promise<RawCall> => {
        const t0 = Date.now();
        const r = await post(path, form, json);
        return { httpStatus: r.status, body: clean(r.body), failure: r.failure ? redact(r.failure) : null, ms: Date.now() - t0 };
      };
      const [parcelInfo, tracking] = await Promise.all([
        call("parcel-info", { "tracking-number": trackingNumber }),
        call("tracking", null, { "tracking-number": [trackingNumber] }),
      ]);
      return { parcelInfo, tracking };
    },
  };
}
