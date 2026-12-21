import { afterEach, describe, expect, test, vi } from "vitest";
import { checkSplit, declaredValueCents, equalSplitCents } from "@/lib/ozon/codSplit";
import { canCreateParcels, ozonMode } from "@/lib/ozon/config";
import { createHttpOzonClient, declaredError, ozonLabelsUrl, parseCities, parseParcelInfo, parseTracking } from "@/lib/ozon/client";
import { mapOzonStatus } from "@/lib/ozon/status";
import { ourTrackingNumber } from "@/lib/ozon/trackingNumber";

afterEach(() => vi.unstubAllGlobals());
const env = (o: Record<string, string>) => o as unknown as NodeJS.ProcessEnv;

describe("توزيع مبلغ التحصيل", () => {
  test("5000 درهم على 5 كرطونات ← 1000 لكل واحدة", () => {
    expect(equalSplitCents(500_000, 5)).toEqual([100_000, 100_000, 100_000, 100_000, 100_000]);
  });
  test("الباقي على الكرطونة الأولى، بالدرهم الكامل", () => {
    expect(equalSplitCents(100_100, 3)).toEqual([33_500, 33_300, 33_300]);
    expect(equalSplitCents(100_050, 2)).toEqual([50_050, 50_000]);
    expect(equalSplitCents(0, 3)).toEqual([0, 0, 0]);
  });
  test("المجموع يساوي المطلوب بالسنتيم، وإلا رسالة بالفرق", () => {
    expect(checkSplit(500_000, [200_000, 100_000, 100_000, 50_000, 50_000])).toEqual({ ok: true });
    const bad = checkSplit(500_000, [100_000, 100_000, 100_000, 100_000, 90_000]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toContain("ناقص");
    expect(checkSplit(500_000, [100_000, -1, 400_001]).ok).toBe(false);
  });
  test("القيمة المصرَّح بها حسب التوثيق: 0 أو فوق 5000 فقط، و50 درهماً على الأقل", () => {
    expect(declaredValueCents(100_000, 99_400)).toBeNull();
    expect(declaredValueCents(500_000, 99_400)).toBeNull();
    expect(declaredValueCents(600_050, 99_400)).toBe(600_100);
    expect(declaredValueCents(0, 99_400)).toBe(99_400);
    expect(declaredValueCents(0, 1_000)).toBe(5_000);
  });
});

describe("رقم التتبع الخاص بنا", () => {
  test("ثابت لنفس الطلبية والجيل والكرطونة، وصيغته مقبولة", () => {
    expect(ourTrackingNumber("TF-2026-0629", 1, 2)).toBe("TF20260629G1C2");
    expect(ourTrackingNumber("TF-2026-0629", 2, 2)).toBe("TF20260629G2C2");
    expect(() => ourTrackingNumber("XX", 1, 1)).toThrow();
  });
});

describe("حالات OzonExpress", () => {
  test.each([
    ["Nouveau Colis", "new"],
    ["Ramassé", "picked_up"],
    ["En cours de livraison", "in_transit"],
    ["Mis en distribution", "in_transit"],
    ["Livré", "delivered"],
    ["Refusé", "refused"],
    ["Retourné", "returned"],
    ["Pas de réponse", "problem"],
    ["Reporté", "problem"],
    ["Annulé", "cancelled"],
    ["???", "other"],
  ])("%s ← %s", (raw, cat) => expect(mapOzonStatus(raw)).toBe(cat));
});

describe("قراءة أجوبة OzonExpress", () => {
  test("جواب الإنشاء كما في التوثيق", () => {
    expect(
      parseParcelInfo({ "TRACKING-NUMBER": "OZE123456789", CITY_ID: "1", CITY_NAME: "Casablanca", PRICE: "250", "DELIVERED-PRICE": "25", "RETURNED-PRICE": "15", "REFUSED-PRICE": "15" }),
    ).toEqual({ trackingNumber: "OZE123456789", cityId: 1, cityName: "Casablanca", price: 250, deliveredPrice: 25, returnedPrice: 15, refusedPrice: 15 });
    expect(parseParcelInfo({ "ADD-PARCEL": { "TRACKING-NUMBER": "X1" } })?.trackingNumber).toBe("X1");
    expect(parseParcelInfo({ MESSAGE: "x" })).toBeNull();
  });
  test("خطأ معلن", () => {
    expect(declaredError({ RESULT: "ERROR", MESSAGE: "Ville introuvable" })).toBe("Ville introuvable");
    expect(declaredError({ "ADD-PARCEL": { RESULT: "ERROR", MESSAGE: "Téléphone invalide" } })).toBe("Téléphone invalide");
    expect(declaredError({ "TRACKING-NUMBER": "X" })).toBeNull();
  });
  test("التتبع بأشكال معقولة، وأي شكل آخر = لا معلومة", () => {
    expect(parseTracking({ A1: { STATUS: "Livré", DATE: "2026-12-21" } }, ["A1"])).toEqual({ A1: { statusRaw: "Livré", at: "2026-12-21" } });
    expect(parseTracking([{ "TRACKING-NUMBER": "B2", HISTORY: [{ STATUT: "Ramassé" }, { STATUT: "Refusé", DATE: "d" }] }], ["B2"])).toEqual({ B2: { statusRaw: "Refusé", at: "d" } });
    expect(parseTracking("nope", ["A1"])).toEqual({});
  });
  test("قائمة المدن كما يُرجعها /cities", () => {
    const rows = parseCities({ CITIES: { "37": { ID: 37, REF: "AGA", NAME: "Agadir", "DELIVERED-PRICE": 35, "RETURNED-PRICE": 0, "REFUSED-PRICE": 10 } } });
    expect(rows).toEqual([{ id: 37, ref: "AGA", name: "Agadir", deliveredPrice: 35, refusedPrice: 10, returnedPrice: 0 }]);
  });
  test("روابط PDF البون والتيكيتات (إعادة الطباعة = نفس الرابط، بلا مفتاح)", () => {
    expect(ozonLabelsUrl("BL1", "10x10")).toBe("https://client.ozoneexpress.ma/pdf-delivery-note-tickets-4-4?dn-ref=BL1");
    expect(ozonLabelsUrl("BL1", "a4")).toBe("https://client.ozoneexpress.ma/pdf-delivery-note-tickets?dn-ref=BL1");
    expect(ozonLabelsUrl("BL1", "standard")).toBe("https://client.ozoneexpress.ma/pdf-delivery-note?dn-ref=BL1");
  });
});

describe("حماية الوضع والمفاتيح", () => {
  test("الوهمي ممنوع في الإنتاج، والحقيقي ممنوع خارجه", () => {
    expect(ozonMode(env({ OZON_MODE: "mock", VERCEL_ENV: "production" }))).toBe("off");
    expect(ozonMode(env({ OZON_MODE: "mock", VERCEL_ENV: "preview" }))).toBe("mock");
    expect(ozonMode(env({ OZON_MODE: "live", VERCEL_ENV: "preview" }))).toBe("readonly");
    expect(ozonMode(env({ OZON_MODE: "live", VERCEL_ENV: "production" }))).toBe("live");
    expect(ozonMode(env({}))).toBe("off");
    expect(ozonMode(env({ OZON_MODE: "anything" }))).toBe("off");
    expect(canCreateParcels("readonly")).toBe(false);
  });

  test("وضع القراءة لا يرسل أي طلب إنشاء أصلاً", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const client = createHttpOzonClient({ customerId: "1", apiKey: "SECRET-KEY-123" }, "readonly");
    const r = await client.addParcel({
      trackingNumber: "TF1G1C1", receiver: "x", phone: "0600000000", cityId: 1, address: "a", note: "n",
      price: 10, declaredValue: null, nature: "n", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(r.kind).toBe("rejected");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("المفتاح لا يظهر أبداً في رسالة خطأ، وجواب 5xx = غير معروف (لا رفض)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom SECRET-KEY-123", { status: 502 })));
    const client = createHttpOzonClient({ customerId: "1", apiKey: "SECRET-KEY-123" }, "live");
    const r = await client.addParcel({
      trackingNumber: "TF1G1C1", receiver: "x", phone: "0600000000", cityId: 1, address: "a", note: "n",
      price: 10, declaredValue: null, nature: "n", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(r.kind).toBe("unknown");
    expect(JSON.stringify(r)).not.toContain("SECRET-KEY-123");
  });

  test("انقطاع الشبكة = غير معروف؛ رفض 4xx صريح = مرفوض", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed https://api.ozonexpress.ma/customers/1/SECRET-KEY-123/add-parcel"); }));
    const client = createHttpOzonClient({ customerId: "1", apiKey: "SECRET-KEY-123" }, "live");
    const input = {
      trackingNumber: "TF1G1C1", receiver: "x", phone: "0600000000", cityId: 1, address: "a", note: "n",
      price: 10, declaredValue: null, nature: "n", stock: 0 as const, open: 1 as const, fragile: 0 as const, replace: 0 as const,
    };
    const down = await client.addParcel(input);
    expect(down.kind).toBe("unknown");
    expect(JSON.stringify(down)).not.toContain("SECRET");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ RESULT: "ERROR", MESSAGE: "Ville introuvable" }), { status: 422 })));
    const rejected = await client.addParcel(input);
    expect(rejected).toMatchObject({ kind: "rejected", message: "Ville introuvable" });
  });

  test("الحقول المرسلة تطابق التوثيق وقرارات المالك (ramassage، فتح الطرد، الوصف)", async () => {
    let sent: FormData | null = null;
    let url = "";
    vi.stubGlobal("fetch", vi.fn(async (u: string, init: RequestInit) => {
      url = u;
      sent = init.body as FormData;
      return new Response(JSON.stringify({ "TRACKING-NUMBER": "TF20260629G1C1", PRICE: "1000" }), { status: 200 });
    }));
    const client = createHttpOzonClient({ customerId: "99", apiKey: "K" }, "live");
    const r = await client.addParcel({
      trackingNumber: "TF20260629G1C1", receiver: "Client", phone: "0612345678", cityId: 37, address: "Rue 1", note: "Commande TF-2026-0629 · Carton 1/5",
      price: 1000, declaredValue: null, nature: "Pièces détachées électroménager", stock: 0, open: 1, fragile: 0, replace: 0,
    });
    expect(r.kind).toBe("ok");
    expect(url).toBe("https://api.ozonexpress.ma/customers/99/K/add-parcel");
    const f = sent as unknown as FormData;
    expect(f.get("tracking-number")).toBe("TF20260629G1C1");
    expect(f.get("parcel-city")).toBe("37");
    expect(f.get("parcel-price")).toBe("1000.00");
    expect(f.get("parcel-stock")).toBe("0");
    expect(f.get("parcel-open")).toBe("1");
    expect(f.get("parcel-nature")).toBe("Pièces détachées électroménager");
    expect(f.get("parcel-declared-value")).toBeNull();
  });
});
