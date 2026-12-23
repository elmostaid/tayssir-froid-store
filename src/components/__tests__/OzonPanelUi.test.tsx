import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/app/admin/(protected)/orders/ozonActions", () => ({
  createOzonShipmentAction: vi.fn(async () => ({ error: null, message: "ok", at: 1 })),
  continueOzonShipmentAction: vi.fn(),
  retryOzonFailedAction: vi.fn(),
  refreshOzonTrackingAction: vi.fn(),
  cancelOzonShipmentAction: vi.fn(),
}));

const { formatMad } = await import("@/lib/format");
const { OzonCreateForm } = await import("@/components/admin/ozon/OzonCreateForm");
const { OzonShipmentCard } = await import("@/components/admin/ozon/OzonShipmentCard");
type Shipment = import("@/lib/ozon/shipments").Shipment;

afterEach(cleanup);

const CITIES = [
  { id: 19, name: "Marrakech", deliveredPriceCents: 3_500 },
  { id: 37, name: "Agadir", deliveredPriceCents: 3_500 },
  { id: 40, name: "Oujda", deliveredPriceCents: 4_500 },
  { id: 41, name: "El Jadida", deliveredPriceCents: 4_500 },
];

const form = (over: Partial<Parameters<typeof OzonCreateForm>[0]> = {}) =>
  render(
    <OzonCreateForm
      orderId={1}
      orderCity="وجدة"
      totalCents={500_000}
      defaultParcels={5}
      cities={CITIES}
      suggestedIds={[41, 40]}
      rememberedId={null}
      mockMode
      {...over}
    />,
  );

describe("نموذج إنشاء الطرود", () => {
  test("5000 درهم على 5 كرطونات ← 1000 × 5، والزر معطّل حتى تُختار المدينة", () => {
    form();
    expect(document.body.textContent).toContain(`${formatMad(5000)} ← ${formatMad(1000)} × 5`);
    const submit = screen.getByRole("button", { name: /إنشاء 5 طرود/ });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    // لا اختيار تلقائي: El Jadida مقترحة لـ«وجدة» لكنها لم تُختر.
    expect(screen.getByRole("button", { name: "El Jadida" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Oujda" }));
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).toContain("قد تضيف فاتورة OzonExpress مصاريف الوزن الزائد");
    expect(document.body.textContent).toContain("لا تُعتبر «مُرسلة» حتى يستلمها الموزّع");
  });

  test("الاختيار السابق لنفس المدينة يظهر مختاراً، ويمكن تغييره", () => {
    form({ rememberedId: 40 });
    expect(document.body.textContent).toContain("اختيارك السابق");
    fireEvent.click(screen.getByRole("button", { name: "تغيير" }));
    expect((screen.getByRole("button", { name: /إنشاء/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("التوزيع اليدوي: الحفظ ممنوع حتى يساوي المجموع 5000", () => {
    form({ rememberedId: 40 });
    fireEvent.click(screen.getByRole("button", { name: "تعديل التوزيع" }));
    const inputs = screen.getAllByRole("spinbutton").slice(1); // الأول = عدد الكرطونات
    expect(inputs).toHaveLength(5);
    expect((inputs[0] as HTMLInputElement).value).toBe("1000");
    fireEvent.change(inputs[0], { target: { value: "1500" } });
    expect(document.body.textContent).toContain("زائد");
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(inputs[1], { target: { value: "500" } });
    expect(document.body.textContent).toContain("✓ المجموع");
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(document.querySelectorAll('input[name="amount"]')).toHaveLength(5);
    expect((document.querySelector('input[name="codMode"]') as HTMLInputElement).value).toBe("manual");
  });

  test("توصيل مجاني (0 درهم): التحصيل = ثمن المنتجات، مع توضيح أن الصفر مقصود", () => {
    form({ totalCents: 497_000, deliveryFeeCents: 0 });
    expect(document.querySelector("[data-free-delivery]")?.textContent).toContain("التوصيل مجاني للزبون (0 درهم)");
    expect(document.body.textContent).toContain(`${formatMad(4970)} ← ${formatMad(994)} × 5`);
    cleanup();
    form({ deliveryFeeCents: 3_000 });
    expect(document.querySelector("[data-free-delivery]")).toBeNull();
  });
});

const parcel = (seq: number, over: Partial<Shipment["parcels"][number]> = {}): Shipment["parcels"][number] => ({
  id: seq,
  seq,
  codCents: 100_000,
  declaredValueCents: null,
  trackingNumber: `TF20260629G1C${seq}`,
  requestState: "created",
  attempts: 1,
  lastError: null,
  deliveredPriceCents: 3_500,
  ozonStatus: "new",
  ozonStatusRaw: "Nouveau Colis",
  ozonStatusAt: null,
  ...over,
});
const shipment = (parcels: Shipment["parcels"], saved = true): Shipment => ({
  id: 9,
  orderId: 1,
  generation: 1,
  status: "active",
  cityId: 19,
  cityName: "Marrakech",
  codTotalCents: 500_000,
  codMode: "equal",
  parcelCount: parcels.length,
  estimatedFeeCents: 17_500,
  parcelNote: null,
  deliveryNoteRef: saved ? "BL1" : null,
  deliveryNoteSaved: saved,
  createdBy: "o",
  createdAt: "2026-12-21T00:00:00Z",
  parcels,
});

describe("live: خطوة تأكيد قبل أي إنشاء حقيقي", () => {
  test("الضغطة الأولى تعرض الملخّص فقط؛ «تأكيد الإنشاء» هو الزر الوحيد الذي يرسل", () => {
    form({ rememberedId: 40, liveMode: true, totalCents: 75_500, defaultParcels: 1 });
    expect(document.querySelector('button[type="submit"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /إنشاء طرد عند OzonExpress/ }));
    const box = document.querySelector("[data-live-confirm]")!;
    expect(box.textContent).toContain("سيُنشأ طرد حقيقي واحد");
    expect(box.textContent).toContain("Oujda");
    expect(box.textContent).toContain(formatMad(755));
    expect(box.textContent).toContain("Commentaire: فارغ");
    const submit = document.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.textContent).toBe("تأكيد الإنشاء");
    fireEvent.click(screen.getByRole("button", { name: "رجوع" }));
    expect(document.querySelector("[data-live-confirm]")).toBeNull();
    expect(document.querySelector('button[type="submit"]')).toBeNull();
  });

  test("أي تغيير بعد الضغطة الأولى يُلغي التأكيد (عدد الكرطونات، الملاحظة)", () => {
    form({ rememberedId: 40, liveMode: true });
    fireEvent.click(screen.getByRole("button", { name: /إنشاء 5 طرود/ }));
    expect(document.querySelector("[data-live-confirm]")).toBeTruthy();
    fireEvent.change(document.querySelector("[data-parcel-note]")!, { target: { value: "المرجو تسليمها مجتمعة" } });
    expect(document.querySelector("[data-live-confirm]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /إنشاء 5 طرود/ }));
    expect(document.querySelector("[data-live-confirm]")!.textContent).toContain("«المرجو تسليمها مجتمعة»");
    fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "4" } });
    expect(document.querySelector("[data-live-confirm]")).toBeNull();
  });
});

describe("ملاحظة Commentaire", () => {
  test("خانة اختيارية فارغة افتراضياً؛ أطول من 200 حرف تمنع الإنشاء", () => {
    form({ rememberedId: 40 });
    const box = document.querySelector("[data-parcel-note]") as HTMLTextAreaElement;
    expect(box.value).toBe("");
    expect(box.name).toBe("note");
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(box, { target: { value: "م".repeat(201) } });
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: "هذه الطلبية فيها 4 كرطونات، المرجو تسليمها مجتمعة" } });
    expect((screen.getByRole("button", { name: /إنشاء 5 طرود/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("البطاقة تعرض Commentaire كما أُرسل، أو «فارغ»", () => {
    const { rerender } = render(<OzonShipmentCard shipment={shipment([parcel(1)])} orderStatus="preparing" owner canCreate deliverySummary="" />);
    expect(document.querySelector("[data-parcel-note-shown]")!.textContent).toContain("فارغ");
    rerender(<OzonShipmentCard shipment={{ ...shipment([parcel(1)]), parcelNote: "المرجو تسليمها مجتمعة" }} orderStatus="preparing" owner canCreate deliverySummary="" />);
    expect(document.querySelector("[data-parcel-note-shown]")!.textContent).toContain("«المرجو تسليمها مجتمعة»");
  });
});

describe("بطاقة الإرسالية", () => {
  test("بعد الإنشاء: الطلبية لم تُعتبر مُرسلة، والطباعة متاحة بلا إنشاء جديد", () => {
    render(<OzonShipmentCard shipment={shipment([1, 2, 3, 4, 5].map((k) => parcel(k)))} orderStatus="preparing" owner canCreate deliverySummary="5 لم تُستلم بعد" />);
    expect(document.body.textContent).toContain("الطلبية لم تُعتبر مُرسلة بعد");
    const primary = screen.getByRole("link", { name: /تحميل التيكيتات PDF 100×100/ });
    expect(primary.getAttribute("href")).toBe("/admin/orders/1/ozon-labels?format=pdf100");
    // ملف 100×100 المصحّح هو الأول والأبرز؛ الرسمي الأصلي يبقى متاحاً؛ A4 احتياط فقط.
    expect(screen.getAllByRole("link")[0]).toBe(primary);
    expect(screen.getByRole("link", { name: "الملف الرسمي الأصلي" }).getAttribute("href")).toBe("/admin/orders/1/ozon-labels?format=10x10");
    expect(screen.getByRole("link", { name: "تيكيتات A4 (احتياط)" })).toBeTruthy();
    expect(document.body.textContent).toContain("بالمقاس الحقيقي (100%");
    expect(document.body.textContent).toContain("صفحة 100×100 مم لكل كرطونة");
    expect(screen.getByRole("link", { name: "بون التوصيل" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "متابعة" })).toBeNull();
    expect(document.querySelectorAll("[data-parcel-state]")).toHaveLength(5);
  });

  test("كرطونة بلا جواب ← «متابعة» بدل إعادة إرسال، ولا طباعة قبل حفظ البون", () => {
    render(
      <OzonShipmentCard
        shipment={shipment([parcel(1), parcel(2), parcel(3, { requestState: "unknown", ozonStatus: null, lastError: "انتهت المهلة دون جواب" }), parcel(4, { requestState: "pending", ozonStatus: null }), parcel(5, { requestState: "pending", ozonStatus: null })], false)}
        orderStatus="preparing"
        owner
        canCreate
        deliverySummary=""
      />,
    );
    expect(screen.getByRole("button", { name: "متابعة" })).toBeTruthy();
    expect(document.body.textContent).toContain("لا تُنشئ أي طرد مكرّر");
    expect(screen.queryByRole("link", { name: /طباعة/ })).toBeNull();
    expect(document.body.textContent).toContain("بلا جواب — يُتحقَّق منه");
  });

  test("تسليم جزئي يظهر لكل كرطونة، وطلبية ملغاة لها طرود ← تحذير أحمر", () => {
    const parcels = [parcel(1, { ozonStatus: "delivered" }), parcel(2, { ozonStatus: "delivered" }), parcel(3, { ozonStatus: "delivered" }), parcel(4, { ozonStatus: "refused" }), parcel(5, { ozonStatus: "returned" })];
    const { rerender } = render(<OzonShipmentCard shipment={shipment(parcels)} orderStatus="shipped" owner canCreate deliverySummary="3 من 5 سُلّمت · 1 رفضها الزبون · 1 راجعة" />);
    expect(document.body.textContent).toContain("3 من 5 سُلّمت · 1 رفضها الزبون · 1 راجعة");
    expect(screen.getAllByText("سُلّم")).toHaveLength(3);
    expect(screen.getByText("رفضه الزبون")).toBeTruthy();
    const warn = document.querySelector("[data-partial-delivery]")!;
    expect(warn.getAttribute("role")).toBe("alert");
    expect(warn.textContent).toContain("تسليم جزئي: 3 من 5 كرطونات سُلّمت · 2 رجعت أو رفضها الزبون");
    expect(warn.textContent).toContain("لا يمكن إلغاء الطلبية ولا تعليمها «راجعة»");
    rerender(<OzonShipmentCard shipment={shipment(parcels)} orderStatus="confirmed" owner canCreate deliverySummary="" />);
    expect(document.querySelector("[data-partial-delivery]")).toBeTruthy();
    expect(document.body.textContent).not.toContain("يمكنك الآن تغيير حالة الطلبية");
    // كل الكرطونات سُلّمت: لا تحذير «جزئي».
    rerender(<OzonShipmentCard shipment={shipment(parcels.map((p) => ({ ...p, ozonStatus: "delivered" as const })))} orderStatus="confirmed" owner canCreate deliverySummary="" />);
    expect(document.querySelector("[data-partial-delivery]")).toBeNull();
    expect(document.body.textContent).toContain("انتهى التوصيل عند OzonExpress");
    rerender(<OzonShipmentCard shipment={shipment(parcels)} orderStatus="cancelled" owner canCreate deliverySummary="" />);
    expect(screen.getAllByRole("alert").map((a) => a.textContent).join()).toContain("احذفها من لوحة OzonExpress");
  });

  test("حساب الخدّام: يرى ويطبع ويحدّث التتبع فقط", () => {
    render(<OzonShipmentCard shipment={shipment([parcel(1)])} orderStatus="preparing" owner={false} canCreate deliverySummary="" />);
    expect(screen.getByRole("button", { name: "تحديث التتبع" })).toBeTruthy();
    expect(screen.queryByText(/إلغاء الربط/)).toBeNull();
    expect(document.querySelector("[data-actual-cost]")).toBeNull(); // التكاليف للمالك فقط.
  });

  test("التكلفة الفعلية: «غير مسجَّلة بعد» حتى الفاتورة، ثم مجموع رسوم الكرطونات — لا التقدير", () => {
    const parcels = [1, 2, 3, 4, 5].map((k) => parcel(k, { ozonStatus: "delivered" }));
    const { rerender } = render(<OzonShipmentCard shipment={shipment(parcels)} orderStatus="shipped" owner canCreate deliverySummary="5 من 5 سُلّمت" />);
    const line = () => document.querySelector("[data-actual-cost]")!;
    expect(line().getAttribute("data-actual-cost")).toBe("pending");
    expect(line().textContent).toContain("غير مسجَّلة بعد");
    expect(line().textContent).toContain("التعريفة التقديرية لا تدخل الأرباح");
    rerender(<OzonShipmentCard shipment={shipment(parcels)} orderStatus="delivered" owner canCreate deliverySummary="5 من 5 سُلّمت" actualDeliveryCostCents={19_500} />);
    expect(line().getAttribute("data-actual-cost")).toBe("recorded");
    expect(line().textContent).toContain(formatMad(195));
    expect(line().textContent).not.toContain(formatMad(175));
  });
});
