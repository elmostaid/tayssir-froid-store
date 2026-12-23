import { sql } from "@/lib/db";
import snapshot from "@/lib/ozon/citiesSnapshot.json";
import type { AddParcelInput, CallResult, OzonCityRow, OzonClient, ParcelInfo, TrackingEntry } from "@/lib/ozon/client";

/**
 * OzonExpress الوهمي (OZON_MODE=mock) — لا يتصل بأي شبكة. ممنوع في الإنتاج
 * (ozonMode يقرأه off هناك).
 *
 * يحفظ ما «أنشأه» في ozon_mock_parcels، فيتصرّف كخادم حقيقي: parcel-info يجد
 * الطرد، ورقم تتبع مكرّر يُرفض، والتتبع يتقدّم مع كل تحديث.
 *
 * علامات في **عنوان الزبون** لاختبار الأعطاب على Preview (الوهمي وحده يقرؤها):
 *   MOCK:DOWN       أول محاولة لكل كرطونة: انقطاع قبل الوصول (لا شيء أُنشئ).
 *   MOCK:LOST@k     الكرطونة k تُنشأ ثم يضيع الجواب (مهلة) — أخطر حالة.
 *   MOCK:REJECT@k   OzonExpress ترفض الكرطونة k صراحةً.
 *   MOCK:PARTIAL    التتبع ينتهي بتسليم جزئي: الأخيرة راجعة، وما قبلها مرفوضة، والباقي سُلّم.
 */

const TRACK_STEPS = ["Nouveau Colis", "Ramassé", "En cours de livraison", "Livré"];

type MockPayload = AddParcelInput & { seq: number; total: number; partial: boolean };

function markers(address: string) {
  const at = (name: string) => {
    const m = new RegExp(`MOCK:${name}@(\\d+)`, "i").exec(address);
    return m ? Number(m[1]) : null;
  };
  return {
    down: /MOCK:DOWN/i.test(address),
    lost: at("LOST"),
    reject: at("REJECT"),
    partial: /MOCK:PARTIAL/i.test(address),
  };
}

/** «Commande TF-… · Carton 2/5» ← (2، 5). */
/**
 * رقم الكرطونة وعددها للسيناريوهات الوهمية (LOST@k، REJECT@k، PARTIAL): من سجلّنا
 * برقم التتبع، لا من Commentaire (الذي صار ملاحظة المالك وحدها، وقد يكون فارغاً).
 */
async function seqOf(trackingNumber: string): Promise<{ seq: number; total: number }> {
  const [r] = await sql<{ seq: number; total: number }[]>`
    select p.seq, s.parcel_count as total from public.ozon_parcels p
    join public.ozon_shipments s on s.id = p.shipment_id where p.tracking_number = ${trackingNumber}`;
  return r ? { seq: r.seq, total: r.total } : { seq: 1, total: 1 };
}

function infoFrom(p: MockPayload, city: OzonCityRow | undefined): ParcelInfo {
  return {
    trackingNumber: p.trackingNumber,
    cityId: p.cityId,
    cityName: city?.name ?? null,
    price: p.price,
    deliveredPrice: city?.deliveredPrice ?? 35,
    returnedPrice: city?.returnedPrice ?? 0,
    refusedPrice: city?.refusedPrice ?? 10,
  };
}

export function mockCities(): OzonCityRow[] {
  return (snapshot.cities as [number, string, string, number, number, number][]).map(([id, ref, name, d, r, t]) => ({
    id,
    ref: ref || null,
    name,
    deliveredPrice: d,
    refusedPrice: r,
    returnedPrice: t,
  }));
}

export function createMockOzonClient(): OzonClient {
  const cityById = new Map(mockCities().map((c) => [c.id, c]));

  return {
    mode: "mock",
    async cities() {
      return { kind: "ok", value: mockCities(), httpStatus: 200 };
    },

    async addParcel(input): Promise<CallResult<ParcelInfo>> {
      const m = markers(input.address);
      const { seq, total } = await seqOf(input.trackingNumber);
      const [existing] = await sql<{ status_step: number }[]>`
        select status_step from public.ozon_mock_parcels where tracking_number = ${input.trackingNumber}
      `;
      if (existing && existing.status_step >= 0) {
        return { kind: "rejected", message: "Numéro de suivi déjà utilisé", httpStatus: 422 };
      }
      if (!cityById.has(input.cityId)) return { kind: "rejected", message: "Ville introuvable", httpStatus: 422 };
      if (m.reject === seq) return { kind: "rejected", message: "Colis refusé par OzonExpress (ville non desservie)", httpStatus: 422 };
      if (m.down && !existing) {
        // محاولة أولى «ما وصلت»: نتذكّرها فقط (status_step = -1 = غير موجود).
        await sql`
          insert into public.ozon_mock_parcels (tracking_number, payload, status_step)
          values (${input.trackingNumber}, ${sql.json({ ...input, seq, total, partial: m.partial } as never)}, -1)
          on conflict (tracking_number) do nothing
        `;
        return { kind: "unknown", message: "تعذّر الاتصال", httpStatus: null };
      }
      const payload: MockPayload = { ...input, seq, total, partial: m.partial };
      await sql`
        insert into public.ozon_mock_parcels (tracking_number, payload, status_step)
        values (${input.trackingNumber}, ${sql.json(payload as never)}, 0)
        on conflict (tracking_number) do update set payload = excluded.payload, status_step = 0
      `;
      if (m.lost === seq) return { kind: "unknown", message: "انتهت المهلة دون جواب", httpStatus: null };
      return { kind: "ok", value: infoFrom(payload, cityById.get(input.cityId)), httpStatus: 200 };
    },

    async parcelInfo(trackingNumber) {
      const [row] = await sql<{ payload: MockPayload; status_step: number }[]>`
        select payload, status_step from public.ozon_mock_parcels where tracking_number = ${trackingNumber}
      `;
      if (!row || row.status_step < 0) return { kind: "not_found", httpStatus: 404 };
      return { kind: "ok", value: infoFrom(row.payload, cityById.get(row.payload.cityId)), httpStatus: 200 };
    },

    async tracking(codes): Promise<CallResult<Record<string, TrackingEntry>>> {
      const rows = await sql<{ tracking_number: string; payload: MockPayload; status_step: number }[]>`
        update public.ozon_mock_parcels set status_step = least(status_step + 1, ${TRACK_STEPS.length - 1})
        where tracking_number = any(${codes}) and status_step >= 0
        returning tracking_number, payload, status_step
      `;
      const out: Record<string, TrackingEntry> = {};
      for (const r of rows) {
        let status = TRACK_STEPS[r.status_step];
        if (r.payload.partial && r.status_step === TRACK_STEPS.length - 1) {
          if (r.payload.seq === r.payload.total && r.payload.total > 1) status = "Retourné";
          else if (r.payload.seq === r.payload.total - 1 && r.payload.total > 2) status = "Refusé";
        }
        out[r.tracking_number] = { statusRaw: status, at: new Date().toISOString() };
      }
      return { kind: "ok", value: out, httpStatus: 200 };
    },

    async addDeliveryNote() {
      const ref = `MOCKBL${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1e4)}`;
      await sql`insert into public.ozon_mock_delivery_notes (ref) values (${ref})`;
      return { kind: "ok", value: { ref }, httpStatus: 200 };
    },

    async addParcelsToDeliveryNote(ref, codes) {
      const known = await sql<{ n: number }[]>`
        select count(*)::int as n from public.ozon_mock_parcels where tracking_number = any(${codes}) and status_step >= 0
      `;
      if (known[0].n !== codes.length) return { kind: "rejected", message: "Colis inconnu", httpStatus: 422 };
      const updated = await sql`
        update public.ozon_mock_delivery_notes
        set codes = (select array(select distinct unnest(codes || ${codes}::text[])))
        where ref = ${ref} and not saved
      `;
      return updated.count === 1
        ? { kind: "ok", value: null, httpStatus: 200 }
        : { kind: "rejected", message: "Bon de livraison introuvable ou déjà sauvegardé", httpStatus: 422 };
    },

    async saveDeliveryNote(ref) {
      await sql`update public.ozon_mock_delivery_notes set saved = true where ref = ${ref}`;
      return { kind: "ok", value: null, httpStatus: 200 };
    },
  };
}
