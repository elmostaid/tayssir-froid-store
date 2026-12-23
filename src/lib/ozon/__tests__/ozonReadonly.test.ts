// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import { canCreateForOrder, livePilotOrders, ozonMode } from "@/lib/ozon/config";
import { createHttpOzonClient } from "@/lib/ozon/client";
import { maskOzonBody, TRACKING_INPUT_RE } from "@/lib/ozon/inspect";

const KEY = "k3y-SECRET-1234567890";
const E = (v: Record<string, string>) => v as unknown as NodeJS.ProcessEnv;

afterEach(() => vi.unstubAllGlobals());

describe("طلبيات التجربة (OZON_LIVE_ORDERS)", () => {
  test("القائمة تُقرأ بأمان، والقيم غير الصالحة تُهمل", () => {
    expect(livePilotOrders(E({ OZON_LIVE_ORDERS: " tf-2026-0612, TF-2026-0613  bad;drop " }))).toEqual([
      "TF-2026-0612",
      "TF-2026-0613",
    ]);
    expect(livePilotOrders(E({}))).toEqual([]);
  });

  test("live: لا إنشاء إلا لطلبية مكتوبة صراحةً؛ القائمة الفارغة = لا شيء", () => {
    const env = E({ OZON_LIVE_ORDERS: "TF-2026-0612" });
    expect(canCreateForOrder("live", "TF-2026-0612", env)).toBe(true);
    expect(canCreateForOrder("live", "TF-2026-0613", env)).toBe(false);
    expect(canCreateForOrder("live", "TF-2026-0612", E({}))).toBe(false);
    expect(canCreateForOrder("readonly", "TF-2026-0612", env)).toBe(false);
    expect(canCreateForOrder("mock", "TF-2026-0613", E({}))).toBe(true);
  });

  test("«*»: أي طلبية مؤهَّلة في live (بضغطة المالك)، ولا شيء في readonly", () => {
    const all = E({ OZON_LIVE_ORDERS: "*" });
    expect(livePilotOrders(all)).toEqual(["*"]);
    expect(canCreateForOrder("live", "TF-2026-0700", all)).toBe(true);
    expect(canCreateForOrder("live", "TF-2026-0694", E({ OZON_LIVE_ORDERS: "TF-2026-0694, *" }))).toBe(true);
    expect(canCreateForOrder("readonly", "TF-2026-0700", all)).toBe(false);
    expect(canCreateForOrder("off", "TF-2026-0700", all)).toBe(false);
    expect(livePilotOrders(E({ OZON_LIVE_ORDERS: "**, all" }))).toEqual([]);
  });

  test("live خارج الإنتاج يبقى قراءة فقط", () => {
    expect(ozonMode(E({ OZON_MODE: "live", VERCEL_ENV: "preview" }))).toBe("readonly");
    expect(ozonMode(E({ OZON_MODE: "readonly", VERCEL_ENV: "preview" }))).toBe("readonly");
  });
});

describe("تقنيع جواب OzonExpress", () => {
  test("الاسم والهاتف والعنوان والملاحظة مخفية؛ المدينة والحالة والمبالغ والتواريخ ظاهرة", () => {
    const masked = maskOzonBody({
      "TRACKING-NUMBER": "KS2846416000001RM",
      RECEIVER: "زبون حقيقي",
      PHONE: "0612345678",
      ADDRESS: "حي ما، زنقة 3",
      NOTE: "اتصل قبل",
      CITY_ID: "19",
      CITY_NAME: "Marrakech",
      PRICE: "1000",
      "DELIVERED-PRICE": "35",
      HISTORY: [{ STATUT: "Livré", DATE: "2026-12-20 14:05:00", COMMENT: "client joint 0698765432" }],
    }) as Record<string, unknown>;
    expect(masked.RECEIVER).toMatch(/^«مخفي/);
    expect(masked.PHONE).toMatch(/^«مخفي/);
    expect(masked.ADDRESS).toMatch(/^«مخفي/);
    expect(masked.NOTE).toMatch(/^«مخفي/);
    expect(masked).toMatchObject({ "TRACKING-NUMBER": "KS2846416000001RM", CITY_NAME: "Marrakech", PRICE: "1000", "DELIVERED-PRICE": "35" });
    const h = (masked.HISTORY as Record<string, string>[])[0];
    expect(h.STATUT).toBe("Livré");
    expect(h.DATE).toBe("2026-12-20 14:05:00");
    expect(h.COMMENT).toBe("client joint «رقم مخفي»");
    expect(JSON.stringify(masked)).not.toMatch(/0612345678|0698765432|زبون حقيقي/);
  });

  test("رقم التتبع المقبول في الفحص", () => {
    expect(TRACKING_INPUT_RE.test("KS2846416000001RM")).toBe(true);
    expect(TRACKING_INPUT_RE.test("TF20260612G1C1")).toBe(true);
    expect(TRACKING_INPUT_RE.test("ks 123")).toBe(false);
    expect(TRACKING_INPUT_RE.test("A/../B")).toBe(false);
  });
});

describe("العميل الحقيقي في القراءة فقط", () => {
  test("rawLookup ينادي parcel-info وtracking فقط، ويحذف المفتاح من الجواب", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(String(url).replace(KEY, "<KEY>"));
      const body = String(url).endsWith("/parcel-info")
        ? { "TRACKING-NUMBER": "KS1", CITY_NAME: "Agadir", PRICE: "500", DEBUG: `echo ${KEY}` }
        : { "KS1": { LAST_TRACKING: "Livré", DATE: "2026-12-20" } };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = createHttpOzonClient({ customerId: "12345", apiKey: KEY }, "readonly");
    const r = await client.rawLookup!("KS1");
    expect(calls.sort()).toEqual([
      "https://api.ozonexpress.ma/customers/12345/<KEY>/parcel-info",
      "https://api.ozonexpress.ma/customers/12345/<KEY>/tracking",
    ]);
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect((r.parcelInfo.body as Record<string, string>).DEBUG).toBe("echo ***");
  });

  test("readonly: الإنشاء والبون مرفوضان دون أي نداء شبكة", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const client = createHttpOzonClient({ customerId: "12345", apiKey: KEY }, "readonly");
    const add = await client.addParcel({
      trackingNumber: "TF1", receiver: "x", phone: "0600000000", cityId: 1, address: "x", note: "", price: 100,
      declaredValue: null, nature: "x", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(add.kind).toBe("rejected");
    expect((await client.addDeliveryNote()).kind).toBe("rejected");
    expect((await client.saveDeliveryNote("R")).kind).toBe("rejected");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("أجوبة OzonExpress الحقيقية (الشكل كما رجع من الـAPI، بقيم مختلَقة)", () => {
  const CODE = "MEK1000000001AA";
  const parcelFound = {
    CHECK_API: { RESULT: "SUCCESS", MESSAGE: "Valide API Key" },
    "PARCEL-INFO": {
      CUSTOMER: { RESULT: "SUCCESS", MESSAGE: "Valid Customer" },
      RESULT: "SUCCESS",
      MESSAGE: "Parcel Found",
      INFOS: {
        "TRACKING-NUMBER": CODE, RECEIVER: "x", PHONE: "0600000000", CITY_ID: "211", CITY_NAME: "Meknes",
        ADDRESS: "x", PRICE: "1400", NOTE: "", "DELIVERED-PRICE": "35", "RETURNED-PRICE": "0", "REFUSED-PRICE": "0",
      },
    },
  };
  const parcelMissing = {
    CHECK_API: { RESULT: "SUCCESS", MESSAGE: "Valide API Key" },
    "PARCEL-INFO": { CUSTOMER: { RESULT: "SUCCESS", MESSAGE: "Valid Customer" }, RESULT: "ERROR", MESSAGE: "Invalid Tracking Number" },
  };
  const tracking = {
    CHECK_API: { RESULT: "SUCCESS", MESSAGE: "Valide API Key" },
    MODE: "MULTI",
    RESULT: "SUCCESS",
    MESSAGE: "Multiple tracking numbers detected",
    "TRACKING-LIST": {
      [CODE]: { RESULT: "SUCCESS", STATUT: "Livré", TIME: "1793045812", TIME_STR: "2026-10-26 20:16" },
      TF0000000000ZZ9: { RESULT: "ERROR", MESSAGE: "Tracking number not found" },
    },
  };
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });

  test("parcel-info: الطرد داخل PARCEL-INFO.INFOS", async () => {
    const { parseParcelInfo } = await import("@/lib/ozon/client");
    expect(parseParcelInfo(parcelFound)).toEqual({
      trackingNumber: CODE, cityId: 211, cityName: "Meknes", price: 1400, deliveredPrice: 35, returnedPrice: 0, refusedPrice: 0,
    });
    expect(parseParcelInfo(parcelMissing)).toBeNull();
  });

  test("tracking: TRACKING-LIST؛ الرقم غير الموجود يُهمل", async () => {
    const { parseTracking } = await import("@/lib/ozon/client");
    const { mapOzonStatus } = await import("@/lib/ozon/status");
    const r = parseTracking(tracking, [CODE, "TF0000000000ZZ9"]);
    expect(r).toEqual({ [CODE]: { statusRaw: "Livré", at: "2026-10-26 20:16" } });
    expect(mapOzonStatus(r[CODE].statusRaw)).toBe("delivered");
  });

  test("العميل: موجود ← ok، «Invalid Tracking Number» ← not_found، «Invalid API Key» ← unknown (لا إعادة إرسال)", async () => {
    let next: unknown = parcelFound;
    vi.stubGlobal("fetch", vi.fn(async () => json(next)));
    const client = createHttpOzonClient({ customerId: "12345", apiKey: KEY }, "readonly");
    expect((await client.parcelInfo(CODE)).kind).toBe("ok");
    next = parcelMissing;
    expect((await client.parcelInfo(CODE)).kind).toBe("not_found");
    next = { CHECK_API: { RESULT: "ERROR", MESSAGE: "Invalid API Key" } };
    expect((await client.parcelInfo(CODE)).kind).toBe("unknown");
    next = tracking;
    const t = await client.tracking([CODE, "TF0000000000ZZ9"]);
    expect(t).toMatchObject({ kind: "ok", value: { [CODE]: { statusRaw: "Livré" } } });
  });
});

describe("add-parcel (live فقط): خطأ معلن ≠ نجاح", () => {
  const input = {
    trackingNumber: "TF1", receiver: "x", phone: "0600000000", cityId: 1, address: "x", note: "", price: 100,
    declaredValue: null, nature: "x", stock: 0 as const, open: 1 as const, fragile: 0 as const, replace: 0 as const,
  };
  test("جواب مغلَّف بنجاح ← ok؛ نفس الشكل مع RESULT=ERROR ← rejected", async () => {
    let next: unknown = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-PARCEL": { RESULT: "SUCCESS", "NEW-PARCEL": { "TRACKING-NUMBER": "TF1", PRICE: "100" } } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(next), { status: 200 })));
    const client = createHttpOzonClient({ customerId: "12345", apiKey: KEY }, "live");
    expect((await client.addParcel(input)).kind).toBe("ok");
    next = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-PARCEL": { RESULT: "ERROR", MESSAGE: "Ville invalide", "TRACKING-NUMBER": "TF1" } };
    expect(await client.addParcel(input)).toMatchObject({ kind: "rejected", message: "Ville invalide" });
  });
});

describe("بون التوصيل: مرجع add-delivery-note مهما كان شكل الجواب", () => {
  test("parseDeliveryNoteRef: مباشر، مغلَّف، أعمق، نصاً — ولا يلتقط رسائل CHECK_API", async () => {
    const { parseDeliveryNoteRef } = await import("@/lib/ozon/client");
    expect(parseDeliveryNoteRef({ ref: "BL123" })).toBe("BL123");
    expect(parseDeliveryNoteRef({ CHECK_API: { RESULT: "SUCCESS", MESSAGE: "Valide API Key" }, "ADD-DELIVERY-NOTE": { RESULT: "SUCCESS", MESSAGE: "Delivery Note Created", REF: "DN-2846416-1" } })).toBe("DN-2846416-1");
    expect(parseDeliveryNoteRef({ CHECK_API: { RESULT: "SUCCESS" }, "ADD-DELIVERY-NOTE": { RESULT: "SUCCESS", "NEW-DELIVERY-NOTE": { Ref: "BL-9" } } })).toBe("BL-9");
    expect(parseDeliveryNoteRef({ "DN-REF": 4512 })).toBe("4512");
    expect(parseDeliveryNoteRef(null, "BL-77")).toBe("BL-77");
    expect(parseDeliveryNoteRef(null, '"BL-78"')).toBe("BL-78");
    expect(parseDeliveryNoteRef(null, "<html>error</html>")).toBeNull();
    expect(parseDeliveryNoteRef({ CHECK_API: { RESULT: "SUCCESS", MESSAGE: "Valide API Key" }, RESULT: "SUCCESS" })).toBeNull();
  });

  test("العميل الحقيقي: مرجع مغلَّف ← ok؛ جواب غير مفهوم ← unknown مع شكل الجواب، بلا المفتاح", async () => {
    let next: unknown = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-DELIVERY-NOTE": { RESULT: "SUCCESS", REF: "DN-1" } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(typeof next === "string" ? next : JSON.stringify(next), { status: 200 })));
    const client = createHttpOzonClient({ customerId: "12345", apiKey: KEY }, "live");
    expect(await client.addDeliveryNote()).toEqual({ kind: "ok", value: { ref: "DN-1" }, httpStatus: 200 });
    next = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-DELIVERY-NOTE": { RESULT: "SUCCESS", ECHO: `x ${KEY}` } };
    const r = await client.addDeliveryNote();
    expect(r.kind).toBe("unknown");
    if (r.kind === "unknown") {
      expect(r.message).toContain("الجواب:");
      expect(r.message).toContain("ADD-DELIVERY-NOTE");
      expect(r.message).not.toContain(KEY);
    }
    next = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-DELIVERY-NOTE": { RESULT: "ERROR", MESSAGE: "Quota", REF: "DN-2" } };
    expect(await client.addDeliveryNote()).toMatchObject({ kind: "rejected" });
    // الإضافة والحفظ: 2xx بلا خطأ معلن ← ok؛ خطأ معلن ← rejected مع الشكل.
    next = { CHECK_API: { RESULT: "SUCCESS" }, "ADD-PARCEL-TO-DELIVERY-NOTE": { RESULT: "SUCCESS" } };
    expect((await client.addParcelsToDeliveryNote("DN-1", ["TF1"])).kind).toBe("ok");
    next = { CHECK_API: { RESULT: "SUCCESS" }, "SAVE-DELIVERY-NOTE": { RESULT: "ERROR", MESSAGE: "Empty delivery note" } };
    const s = await client.saveDeliveryNote("DN-1");
    expect(s).toMatchObject({ kind: "rejected" });
    if (s.kind === "rejected") expect(s.message).toContain("Empty delivery note");
  });
});
