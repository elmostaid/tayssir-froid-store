"use client";

import { useActionState, useMemo, useState } from "react";
import { createOzonShipmentAction, type OzonActionState } from "@/app/admin/(protected)/orders/ozonActions";
import { checkSplit, equalSplitCents, formatDh } from "@/lib/ozon/codSplit";

export type OzonCityOption = { id: number; name: string; deliveredPriceCents: number };

/** نفس حدّ الخادم (PARCEL_NOTE_MAX). */
const NOTE_MAX = 200;

const toCentsSafe = (v: string) => {
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

const initial: OzonActionState = { error: null, message: null, at: null };

function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f\u064B-\u065F\u0640]/g, "").toLowerCase().trim();
}

/**
 * إنشاء طرود OzonExpress بضغطة واحدة: المدينة، عدد الكرطونات، والتحصيل
 * موزّعاً بالتساوي (قابل للتعديل). لا شيء آخر.
 */
export function OzonCreateForm({
  orderId,
  orderCity,
  totalCents,
  deliveryFeeCents = null,
  defaultParcels,
  cities,
  suggestedIds,
  rememberedId,
  mockMode,
  liveMode = false,
}: {
  orderId: number;
  orderCity: string;
  totalCents: number;
  /** مصاريف التوصيل المحصَّلة من الزبون (0 = مجاني، قيمة صحيحة). */
  deliveryFeeCents?: number | null;
  defaultParcels: number;
  cities: OzonCityOption[];
  suggestedIds: number[];
  rememberedId: number | null;
  mockMode: boolean;
  /** إنشاء حقيقي: خطوة تأكيد قبل الإرسال (لا ضغطة واحدة تُنشئ طرداً حقيقياً). */
  liveMode?: boolean;
}) {
  const [state, formAction, pending] = useActionState(createOzonShipmentAction, initial);
  const [cityId, setCityId] = useState<number | null>(rememberedId);
  const [search, setSearch] = useState("");
  const [count, setCount] = useState(Math.min(Math.max(defaultParcels, 1), 20));
  const [manual, setManual] = useState(false);
  const [amounts, setAmounts] = useState<string[]>([]);
  // فارغة افتراضياً: لا شيء يُكتب في Commentaire إلا ما يكتبه المالك.
  const [note, setNote] = useState("");
  const noteLength = [...note.replace(/\s+/g, " ").trim()].length;

  const byId = useMemo(() => new Map(cities.map((c) => [c.id, c])), [cities]);
  const city = cityId ? byId.get(cityId) ?? null : null;
  const equal = equalSplitCents(totalCents, count);
  const manualCents = amounts.slice(0, count).map((a) => Math.round(Number(a) * 100) || 0);
  const split = manual ? checkSplit(totalCents, manualCents) : { ok: true as const };

  const results = useMemo(() => {
    const q = fold(search);
    if (q.length < 2) return [];
    return cities.filter((c) => fold(c.name).includes(q)).slice(0, 8);
  }, [search, cities]);
  const suggestions = suggestedIds.map((id) => byId.get(id)).filter((c): c is OzonCityOption => Boolean(c));

  const changeCount = (n: number) => {
    const next = Math.min(Math.max(Math.floor(n) || 1, 1), 20);
    setCount(next);
    if (manual) setAmounts(equalSplitCents(totalCents, next).map((c) => String(c / 100)));
  };
  const startManual = () => {
    setAmounts(equal.map((c) => String(c / 100)));
    setManual(true);
  };

  const canSubmit = Boolean(city) && split.ok && noteLength <= NOTE_MAX && !pending;
  // التأكيد يخصّ هذه القيم بالضبط: أي تغيير بعده يُلغيه ويطلب تأكيداً جديداً.
  const confirmKey = JSON.stringify([cityId, count, manual, amounts.slice(0, count), note.trim()]);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const confirming = liveMode && confirmedKey === confirmKey;
  const amountsShown = manual ? amounts.slice(0, count).map((a) => toCentsSafe(a)) : equal;

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="cityId" value={cityId ?? ""} />
      <input type="hidden" name="parcelCount" value={count} />
      <input type="hidden" name="codMode" value={manual ? "manual" : "equal"} />
      {manual && amounts.slice(0, count).map((a, i) => <input key={i} type="hidden" name="amount" value={a} />)}

      {/* المدينة */}
      <div>
        <p className="text-sm font-medium text-neutral-700">
          مدينة OzonExpress <span className="text-neutral-500">(مدينة الطلبية: «{orderCity}»)</span>
        </p>
        {city ? (
          <div className="mt-1 flex items-center justify-between gap-2 rounded-lg border-2 border-brand-turquoise bg-brand-turquoise-tint px-3 py-2">
            <span className="text-sm font-semibold text-neutral-800">
              <bdi>{city.name}</bdi> <span className="font-normal text-neutral-600">· {formatDh(city.deliveredPriceCents)} للكرطونة</span>
              {cityId === rememberedId && <span className="ms-1 text-[11px] text-neutral-500">(اختيارك السابق لهذه المدينة)</span>}
            </span>
            <button type="button" onClick={() => setCityId(null)} className="text-xs font-semibold text-brand-turquoise-dark underline">
              تغيير
            </button>
          </div>
        ) : (
          <>
            {suggestions.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {suggestions.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setCityId(c.id)}
                    className="min-h-9 rounded-full border border-neutral-300 bg-white px-3 text-xs font-semibold text-neutral-700"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث في مدن OzonExpress (بالحروف اللاتينية)"
              className="mt-2 min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm"
              dir="ltr"
            />
            {results.length > 0 && (
              <ul className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-neutral-200 bg-white">
                {results.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setCityId(c.id);
                        setSearch("");
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-start text-sm hover:bg-neutral-50"
                    >
                      <span dir="ltr">{c.name}</span>
                      <span className="text-xs text-neutral-500">{formatDh(c.deliveredPriceCents)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-[11px] text-neutral-500">
              الاقتراحات لا تُختار تلقائياً: تأكّد من المدينة (والحي في الدار البيضاء).
            </p>
          </>
        )}
      </div>

      {/* الكرطونات والتحصيل */}
      <div className="grid grid-cols-[7rem_1fr] items-start gap-3">
        <label className="text-sm">
          <span className="mb-1 block font-medium text-neutral-700">الكرطونات</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            value={count}
            onChange={(e) => changeCount(Number(e.target.value))}
            className="min-h-11 w-full rounded-lg border border-neutral-300 px-3 text-sm tabular-nums"
          />
        </label>
        <div className="text-sm">
          <span className="mb-1 block font-medium text-neutral-700">التحصيل من الزبون</span>
          {!manual ? (
            <p className="min-h-11 py-2 text-neutral-800">
              <span className="font-semibold">{formatDh(totalCents)}</span>
              {count > 1 && (
                <span className="text-neutral-600">
                  {" "}
                  ← {equal.every((a) => a === equal[0]) ? `${formatDh(equal[0])} × ${count}` : equal.map((a) => formatDh(a)).join(" + ")}
                </span>
              )}
              {count > 1 && (
                <button type="button" onClick={startManual} className="ms-2 text-xs font-semibold text-brand-turquoise-dark underline">
                  تعديل التوزيع
                </button>
              )}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {Array.from({ length: count }, (_, i) => (
                <label key={i} className="flex items-center gap-2 text-xs text-neutral-600">
                  <span className="w-16 shrink-0">كرطونة {i + 1}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    value={amounts[i] ?? ""}
                    onChange={(e) => setAmounts((cur) => cur.map((v, j) => (j === i ? e.target.value : v)))}
                    className="min-h-9 w-32 rounded-lg border border-neutral-300 px-2 text-sm tabular-nums"
                  />
                  <span>درهم</span>
                </label>
              ))}
              <p className={`text-xs ${split.ok ? "text-green-700" : "font-semibold text-red-700"}`}>
                {split.ok ? `✓ المجموع ${formatDh(totalCents)}` : split.message}
              </p>
              <button type="button" onClick={() => setManual(false)} className="self-start text-xs font-semibold text-neutral-600 underline">
                الرجوع للتوزيع بالتساوي
              </button>
            </div>
          )}
        </div>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-semibold text-neutral-700">
          ملاحظة للموزّع <span className="font-normal text-neutral-500">(اختيارية)</span>
        </span>
        <textarea
          name="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          maxLength={NOTE_MAX + 20}
          placeholder="مثال: هذه الطلبية فيها 4 كرطونات، المرجو تسليمها مجتمعة"
          className="rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          data-parcel-note
        />
        <span className={`text-[11px] ${noteLength > NOTE_MAX ? "font-semibold text-red-700" : "text-neutral-500"}`}>
          تظهر بنفس النص في خانة Commentaire على تيكيت كل كرطونة. فارغة = لا شيء في Commentaire. {noteLength}/{NOTE_MAX}
        </span>
      </label>

      {deliveryFeeCents === 0 && (
        <p className="text-[11px] text-neutral-600" data-free-delivery>
          التوصيل مجاني للزبون (0 درهم): التحصيل = ثمن المنتجات فقط.
        </p>
      )}

      {city && (
        <p className="text-[11px] text-neutral-500">
          تقدير التوصيل: {count} × {formatDh(city.deliveredPriceCents)} = {formatDh(count * city.deliveredPriceCents)} — تعريفة أساسية
          فقط، وقد تضيف فاتورة OzonExpress مصاريف الوزن الزائد. التكلفة الفعلية تُسجَّل من الفاتورة كما اليوم.
        </p>
      )}

      {state.error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-2 text-sm font-semibold text-red-700">{state.error}</p>}

      {liveMode && !confirming && (
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => setConfirmedKey(confirmKey)}
          className="min-h-11 rounded-full bg-brand-orange px-5 text-sm font-semibold text-white disabled:bg-neutral-300"
        >
          {`إنشاء ${count === 1 ? "طرد" : `${count} طرود`} عند OzonExpress`}
        </button>
      )}
      {confirming && city && (
        <div role="alertdialog" aria-label="تأكيد الإنشاء الحقيقي" className="flex flex-col gap-2 rounded-xl border-2 border-brand-orange bg-orange-50 p-3 text-sm" data-live-confirm>
          <p className="font-bold text-neutral-900">تأكيد: سيُنشأ {count === 1 ? "طرد حقيقي واحد" : `${count} طرود حقيقية`} عند OzonExpress</p>
          <ul className="list-inside list-disc text-xs text-neutral-800">
            <li>
              المدينة: <bdi className="font-semibold">{city.name}</bdi>
            </li>
            <li>
              التحصيل: <span className="font-semibold">{formatDh(totalCents)}</span>
              {count > 1 && <> ({amountsShown.map((c) => formatDh(c)).join(" + ")})</>}
            </li>
            <li>Commentaire: {note.trim() ? <span className="font-semibold">«{note.replace(/\s+/g, " ").trim()}»</span> : "فارغ"}</li>
          </ul>
          <p className="text-[11px] text-neutral-600">الطرد لا يُعدَّل ولا يُحذف عبر الربط بعد إنشائه.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={!canSubmit}
              className="min-h-11 rounded-full bg-brand-orange px-5 text-sm font-bold text-white disabled:bg-neutral-300"
            >
              {pending ? "جارٍ الإنشاء… لا تغلق الصفحة" : "تأكيد الإنشاء"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirmedKey(null)}
              className="min-h-11 rounded-full border border-neutral-300 bg-white px-5 text-sm font-semibold text-neutral-700"
            >
              رجوع
            </button>
          </div>
        </div>
      )}
      {!liveMode && (
        <button
          type="submit"
          disabled={!canSubmit}
          className="min-h-11 rounded-full bg-brand-orange px-5 text-sm font-semibold text-white disabled:bg-neutral-300"
        >
          {pending ? "جارٍ الإنشاء… لا تغلق الصفحة" : `إنشاء ${count === 1 ? "طرد" : `${count} طرود`} عند OzonExpress`}
        </button>
      )}
      <p className="text-[11px] text-neutral-500">
        الطلبية تبقى بحالتها الحالية: لا تُعتبر «مُرسلة» حتى يستلمها الموزّع.
        {mockMode && " · وضع تجريبي: OzonExpress وهمي، لا طرد حقيقي."}
      </p>
    </form>
  );
}
