import { beforeAll, describe, expect, test } from "vitest";
import { phoneKey, maskPhoneKey } from "@/lib/crm/phoneKey";
import { buildCustomers, customerProducts, segmentOf } from "@/lib/crm/customers";
import { buildOpportunities, contactState, type ContactRow } from "@/lib/crm/opportunities";
import { DEFAULT_CRM_RULES, parseCrmRules, validateCrmRules, type CrmRules } from "@/lib/crm/rules";
import { addDays, casablancaToday, daysBetween, type LineFact, type OrderFact } from "@/lib/crm/facts";

const RULES: CrmRules = { ...DEFAULT_CRM_RULES };
const TODAY = "2026-12-12";

let seq = 0;
function order(p: Partial<OrderFact> & { phone?: string }): OrderFact {
  seq += 1;
  const day = p.day ?? "2026-11-01";
  const phone = p.phone ?? "0611111111";
  return {
    id: p.id ?? seq,
    orderNumber: p.orderNumber ?? `TF-T-${seq}`,
    status: p.status ?? "delivered",
    source: p.source ?? "whatsapp",
    createdAt: p.createdAt ?? `${day}T10:00:00.000Z`,
    day,
    itemsCents: p.itemsCents ?? 100_000,
    cogsCents: p.cogsCents ?? 70_000,
    fullSnapshot: p.fullSnapshot ?? true,
    deliveryFeeCents: p.deliveryFeeCents ?? 3_500,
    deliveryCostCents: p.deliveryCostCents === undefined ? 3_500 : p.deliveryCostCents,
    deliveryCostSource: p.deliveryCostSource ?? "carrier",
    archived: p.archived ?? false,
    customerName: p.customerName ?? "زبون",
    cityRaw: p.cityRaw ?? "تطوان",
    phoneKey: p.phoneKey === undefined ? phoneKey(phone) : p.phoneKey,
    phoneRaw: phone,
    cancellationReason: p.cancellationReason ?? null,
  };
}

function contact(p: Partial<ContactRow> & { phoneKey: string; day: string }): ContactRow {
  seq += 1;
  return {
    id: seq,
    kind: "contact",
    channel: "call",
    outcome: "no_answer",
    note: null,
    nextFollowUpOn: null,
    relatedOrderId: null,
    createdBy: "owner@test",
    createdAt: `${p.day}T12:00:00.000Z`,
    ...p,
  };
}

describe("مفتاح الزبون", () => {
  test("نفس الرقم بكل صيغه = زبون واحد", () => {
    for (const raw of ["0612345678", "+212612345678", "06 12 34 56 78", "0612-345-678", "00212612345678"]) {
      expect(phoneKey(raw)).toBe("0612345678");
    }
  });
  test("رقم غير صالح لا مفتاح له ولا يُدمج", () => {
    expect(phoneKey("061234567")).toBeNull();
    expect(phoneKey("0812345678")).toBeNull();
    expect(phoneKey("")).toBeNull();
  });
  test("رقمان يختلفان برقم واحد يبقيان زبونين", () => {
    expect(phoneKey("0612346078")).not.toBe(phoneKey("0612346678"));
  });
  test("التقنيع: آخر أربعة أرقام فقط", () => {
    expect(maskPhoneKey("0612345678")).toBe("…5678");
  });
});

describe("رابط الزبون المعتم", () => {
  beforeAll(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-secret-for-tokens";
  });
  test("ذهاب وإياب، ثابت، وبلا أرقام الهاتف", async () => {
    const { customerToken, phoneKeyFromToken } = await import("@/lib/crm/customerToken");
    const t = customerToken("0612345678");
    expect(customerToken("0612345678")).toBe(t);
    expect(t).not.toContain("612345678");
    expect(phoneKeyFromToken(t)).toBe("0612345678");
  });
  test("رمز معدَّل أو عشوائي يُرفض", async () => {
    const { customerToken, phoneKeyFromToken } = await import("@/lib/crm/customerToken");
    const t = customerToken("0612345678");
    const flipped = (t[5] === "A" ? "B" : "A");
    expect(phoneKeyFromToken(t.slice(0, 5) + flipped + t.slice(6))).toBeNull();
    expect(phoneKeyFromToken("abc")).toBeNull();
    expect(phoneKeyFromToken("")).toBeNull();
    expect(phoneKeyFromToken(null)).toBeNull();
  });
});

describe("المعايير", () => {
  test("القيمة المحفوظة تُدمج فوق الافتراضي، والخاطئ يُتجاهل", () => {
    const r = parseCrmRules({ inactiveDays: 120, newMaxDays: "abc", vipTopShare: 0.2, extra: 5 });
    expect(r.inactiveDays).toBe(120);
    expect(r.newMaxDays).toBe(DEFAULT_CRM_RULES.newMaxDays);
    expect(r.vipTopShare).toBe(0.2);
    expect(parseCrmRules(null)).toEqual(DEFAULT_CRM_RULES);
  });
  test("الحفظ يرفض القيمة الخاطئة بدل تجاهلها", () => {
    const bad = validateCrmRules({ ...DEFAULT_CRM_RULES, inactiveDays: -3 });
    expect(bad).toEqual({ ok: false, field: "inactiveDays" });
    expect(validateCrmRules({ ...DEFAULT_CRM_RULES }).ok).toBe(true);
  });
});

describe("التصنيف", () => {
  const base = { delivered: 1, visits: 1, avgGapDays: null, daysSinceLastDelivered: 10, firstDeliveredDay: "2026-12-02" };
  test("الحدود بالضبط", () => {
    expect(segmentOf({ ...base, delivered: 0, daysSinceLastDelivered: null, firstDeliveredDay: null }, RULES, TODAY)).toBe("prospect");
    expect(segmentOf({ ...base, firstDeliveredDay: addDays(TODAY, -45) }, RULES, TODAY)).toBe("new");
    expect(segmentOf({ ...base, firstDeliveredDay: addDays(TODAY, -46), daysSinceLastDelivered: 46 }, RULES, TODAY)).toBe("one_time");
    expect(segmentOf({ ...base, daysSinceLastDelivered: 90 }, RULES, TODAY)).not.toBe("inactive");
    expect(segmentOf({ ...base, daysSinceLastDelivered: 91 }, RULES, TODAY)).toBe("inactive");
    expect(segmentOf({ ...base, visits: 2, delivered: 2, avgGapDays: 20 }, RULES, TODAY)).toBe("regular");
    expect(segmentOf({ ...base, visits: 4, delivered: 4, avgGapDays: 60 }, RULES, TODAY)).toBe("loyal");
    expect(segmentOf({ ...base, visits: 3, delivered: 3, avgGapDays: 35, daysSinceLastDelivered: 60 }, RULES, TODAY)).toBe("loyal");
    expect(segmentOf({ ...base, visits: 3, delivered: 3, avgGapDays: 36, daysSinceLastDelivered: 20 }, RULES, TODAY)).toBe("regular");
  });
});

describe("بناء الزبائن", () => {
  test("0 و+212 زبون واحد، والأرقام غير الصالحة منفصلة", () => {
    const orders = [
      order({ phone: "0622222222", day: "2026-10-01" }),
      order({ phone: "+212622222222", day: "2026-11-01" }),
      order({ phone: "12345", phoneKey: null, day: "2026-11-02" }),
    ];
    const { customers, invalidPhoneOrders } = buildCustomers({ orders, rules: RULES, today: TODAY });
    expect(customers).toHaveLength(1);
    expect(customers[0].delivered).toBe(2);
    expect(invalidPhoneOrders).toHaveLength(1);
  });

  test("الزيارات: طلبيتان بينهما أقل من 3 أيام = زيارة واحدة، والفاصل المعتاد", () => {
    const k = "0633333333";
    const orders = [
      order({ phone: k, day: "2026-09-01" }),
      order({ phone: k, day: "2026-09-02" }),
      order({ phone: k, day: "2026-10-01" }),
      order({ phone: k, day: "2026-10-31" }),
    ];
    const c = buildCustomers({ orders, rules: RULES, today: TODAY }).customers[0];
    expect(c.visits).toBe(3);
    expect(c.avgGapDays).toBe(30); // (31/10 − 01/09) = 60 يوماً ÷ 2
    expect(c.expectedNextDay).toBe("2026-11-30");
    expect(c.daysSinceLastDelivered).toBe(42);
  });

  test("المبيعات والربح من المسلّمة فقط؛ المرسلة والملغاة والمرتجعة منفصلة؛ المؤرشفة بحالتها", () => {
    const k = "0644444444";
    const orders = [
      order({ phone: k, status: "delivered", itemsCents: 200_000, cogsCents: 150_000 }),
      order({ phone: k, status: "delivered", itemsCents: 50_000, cogsCents: 20_000, fullSnapshot: false }),
      order({ phone: k, status: "shipped", itemsCents: 99_000 }),
      order({ phone: k, status: "cancelled", archived: true, itemsCents: 77_000 }),
      order({ phone: k, status: "returned", itemsCents: 66_000 }),
    ];
    const c = buildCustomers({ orders, rules: RULES, today: TODAY }).customers[0];
    expect(c.salesCents).toBe(250_000);
    expect(c.grossProfitCents).toBe(80_000);
    expect(c.shippedSalesCents).toBe(99_000);
    expect([c.delivered, c.shipped, c.open, c.cancelled, c.returned]).toEqual([2, 1, 1, 1, 1]);
    expect(c.approximateProfitOrders).toBe(1);
    expect(c.avgOrderCents).toBe(125_000);
  });

  test("VIP تلقائي: أعلى 10% في الربح وفوق الحد الأدنى؛ والتعيين اليدوي يغلب", () => {
    const orders: OrderFact[] = [];
    for (let i = 0; i < 20; i += 1) {
      const phone = `06${String(10_000_000 + i)}`;
      orders.push(order({ phone, itemsCents: 100_000 + i * 50_000, cogsCents: 50_000 }));
    }
    const top = phoneKey(`06${String(10_000_000 + 19)}`)!;
    const second = phoneKey(`06${String(10_000_000 + 18)}`)!;
    const forced = phoneKey(`06${String(10_000_000 + 0)}`)!;
    const { byKey } = buildCustomers({
      orders,
      rules: RULES,
      today: TODAY,
      profiles: [
        { phoneKey: forced, customerType: "shop", vipOverride: true, notes: null, doNotContact: false, updatedBy: "x", updatedAt: "" },
        { phoneKey: second, customerType: "shop", vipOverride: false, notes: null, doNotContact: false, updatedBy: "x", updatedAt: "" },
      ],
    });
    expect(byKey.get(top)!.vip).toBe(true);
    expect(byKey.get(second)!.vipAuto).toBe(true);
    expect(byKey.get(second)!.vip).toBe(false);
    expect(byKey.get(forced)!.vip).toBe(true);
  });

  test("مجموع الزبائن = مجموع الطلبيات المسلّمة (لا ضياع ولا تكرار)", () => {
    const orders = Array.from({ length: 30 }, (_, i) =>
      order({ phone: `07${String(20_000_000 + (i % 7))}`, status: i % 5 === 0 ? "cancelled" : "delivered", itemsCents: 1_000 * (i + 1) })
    );
    const { customers } = buildCustomers({ orders, rules: RULES, today: TODAY });
    const fromOrders = orders.filter((o) => o.status === "delivered").reduce((s, o) => s + o.itemsCents, 0);
    expect(customers.reduce((s, c) => s + c.salesCents, 0)).toBe(fromOrders);
  });

  test("المنتجات المعتادة: ما تكرّر في أكثر من زيارة أولاً", () => {
    const k = "0655555555";
    const o1 = order({ phone: k, day: "2026-10-01" });
    const o2 = order({ phone: k, day: "2026-11-01" });
    const line = (orderId: number, productId: number, salesCents: number): LineFact => ({
      orderId, productId, sku: `SKU-${productId}`, name: `منتج ${productId}`, categoryId: 1, categoryName: "قسم", quantity: 2, salesCents, cogsCents: 0,
    });
    const lines = [line(o1.id, 1, 1_000), line(o2.id, 1, 1_000), line(o1.id, 2, 90_000)];
    const c = buildCustomers({ orders: [o1, o2], lines, rules: RULES, today: TODAY }).customers[0];
    const products = customerProducts(c, [o1, o2], lines, RULES);
    expect(products.map((p) => [p.productId, p.visits])).toEqual([[1, 2], [2, 1]]);
    expect(c.topCategory).toBe("قسم");
  });
});

describe("الفرص التجارية", () => {
  const k = "0666666666";
  const regular = () => [order({ phone: k, day: "2026-09-01" }), order({ phone: k, day: "2026-09-21" })];
  const build = (orders: OrderFact[], contacts: ContactRow[] = [], profiles = undefined as never) => {
    const { customers } = buildCustomers({ orders, rules: RULES, today: TODAY, profiles });
    return buildOpportunities({ customers, contacts, rules: RULES, today: TODAY });
  };

  test("متأخر: صمت أطول من ضعف فاصله ومن 30 يوماً", () => {
    const r = build(regular());
    expect(r.items).toHaveLength(1);
    expect(r.items[0].kind).toBe("overdue");
    expect(r.items[0].reason).toContain("20");
  });

  test("اقترب موعده: لم يتأخر بعد والموعد خلال 5 أيام", () => {
    const orders = [order({ phone: k, day: "2026-11-02" }), order({ phone: k, day: "2026-11-22" })];
    const r = build(orders);
    expect(r.items[0]?.kind).toBe("due_soon");
  });

  test("زبون مهم توقف (طلبية واحدة كبيرة)", () => {
    const r = build([order({ phone: k, day: "2026-10-01", itemsCents: 1_000_000, cogsCents: 700_000 })]);
    expect(r.items[0]?.kind).toBe("important_stopped");
  });

  test("طلبية جارية تستبعده", () => {
    const r = build([...regular(), order({ phone: k, day: "2026-12-10", status: "shipped" })]);
    expect(r.items).toHaveLength(0);
    expect(r.excluded.open_order).toBe(1);
  });

  test("التأجيل يخفيه حتى موعده، ثم يعود", () => {
    const snooze = contact({ phoneKey: k, day: "2026-12-10", kind: "snooze", channel: null, outcome: null, nextFollowUpOn: "2026-12-20" });
    expect(build(regular(), [snooze]).excluded.snoozed).toBe(1);
    const past = contact({ phoneKey: k, day: "2026-12-01", kind: "snooze", channel: null, outcome: null, nextFollowUpOn: "2026-12-12" });
    expect(build(regular(), [past]).items[0]?.kind).toBe("follow_up");
  });

  test("الإغلاق يخفيه، وطلبية مسلّمة جديدة بعده تعيده، و«إعادة فتح» تلغيه", () => {
    const close = contact({ phoneKey: k, day: "2026-10-30", kind: "close", channel: null, outcome: null });
    expect(build(regular(), [close]).excluded.closed).toBe(1);
    const orders = [...regular(), order({ phone: k, day: "2026-11-01" })];
    // بعد الإغلاق تسلّم طلبية أخرى: الإغلاق لم يعد سارياً
    const r = build(orders, [close]);
    expect(r.excluded.closed).toBe(0);
    const reopen = contact({ phoneKey: k, day: "2026-11-02", kind: "reopen", channel: null, outcome: null });
    expect(build(regular(), [close, reopen]).excluded.closed).toBe(0);
  });

  test("تواصل حديث يمنع التكرار، إلا إن حلّ موعد متابعة", () => {
    const recent = contact({ phoneKey: k, day: "2026-12-09" });
    expect(build(regular(), [recent]).excluded.recently_contacted).toBe(1);
    const due = contact({ phoneKey: k, day: "2026-12-09", nextFollowUpOn: "2026-12-11" });
    expect(build(regular(), [due]).items[0]?.kind).toBe("follow_up");
  });

  test("«لا تتصل» و«رقم خاطئ» يستبعدان", () => {
    const profiles = [{ phoneKey: k, customerType: "unknown", vipOverride: null, notes: null, doNotContact: true, updatedBy: "x", updatedAt: "" }];
    const { customers } = buildCustomers({ orders: regular(), rules: RULES, today: TODAY, profiles });
    expect(buildOpportunities({ customers, contacts: [], rules: RULES, today: TODAY }).excluded.do_not_contact).toBe(1);
    const wrong = contact({ phoneKey: k, day: "2026-11-01", outcome: "wrong_number" });
    expect(build(regular(), [wrong]).excluded.wrong_number).toBe(1);
  });

  test("الترتيب: الأعلى ربحاً وولاءً أولاً", () => {
    const a = "0677777771";
    const b = "0677777772";
    const orders = [
      order({ phone: a, day: "2026-09-01", itemsCents: 50_000, cogsCents: 40_000 }),
      order({ phone: a, day: "2026-09-21", itemsCents: 50_000, cogsCents: 40_000 }),
      order({ phone: b, day: "2026-09-01", itemsCents: 300_000, cogsCents: 150_000 }),
      order({ phone: b, day: "2026-09-21", itemsCents: 300_000, cogsCents: 150_000 }),
    ];
    const r = build(orders);
    expect(r.items.map((i) => i.customer.key)).toEqual([b, a]);
  });

  test("حالة التواصل تُقرأ من الأحدث", () => {
    const rows = [
      contact({ phoneKey: k, day: "2026-12-01", nextFollowUpOn: "2026-12-05" }),
      contact({ phoneKey: k, day: "2026-12-03", outcome: "interested", nextFollowUpOn: "2026-12-15" }),
    ];
    const s = contactState(rows, TODAY);
    expect(s.lastContact?.outcome).toBe("interested");
    expect(s.nextFollowUpOn).toBe("2026-12-15");
  });
});

describe("التواريخ", () => {
  test("الفروق والإضافة", () => {
    expect(daysBetween("2026-11-30", "2026-12-12")).toBe(12);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(casablancaToday(new Date("2026-12-12T23:30:00Z"))).toMatch(/^2026-12-1[23]$/);
  });
});
