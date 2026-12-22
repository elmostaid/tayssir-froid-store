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
