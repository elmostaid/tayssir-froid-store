import { addDays, type DayRange } from "@/lib/crm/facts";

/** قراءة فلاتر الجغرافيا من الرابط — نقية، ومشتركة بين الصفحتين. */

export type GeoPreset = "all" | "month" | "prev_month" | "30" | "90" | "year" | "custom";

export const GEO_PRESET_LABELS: Record<GeoPreset, string> = {
  all: "منذ الانطلاق",
  month: "هذا الشهر",
  prev_month: "الشهر الماضي",
  "30": "آخر 30 يوماً",
  "90": "آخر 90 يوماً",
  year: "هذه السنة",
  custom: "فترة محددة",
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type GeoParams = {
  preset: GeoPreset;
  range: DayRange;
  region: string;
  city: string;
  categoryId: number | null;
};

export function parseGeoParams(sp: Record<string, string | undefined>, today: string): GeoParams {
  const preset = (Object.keys(GEO_PRESET_LABELS).includes(sp.p ?? "") ? sp.p : "all") as GeoPreset;
  let range: DayRange = { from: null, to: null };
  const month = today.slice(0, 7);
  if (preset === "month") range = { from: `${month}-01`, to: today };
  else if (preset === "prev_month") {
    const first = `${month}-01`;
    const lastPrev = addDays(first, -1);
    range = { from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev };
  } else if (preset === "30") range = { from: addDays(today, -29), to: today };
  else if (preset === "90") range = { from: addDays(today, -89), to: today };
  else if (preset === "year") range = { from: `${today.slice(0, 4)}-01-01`, to: today };
  else if (preset === "custom") {
    range = { from: DAY.test(sp.from ?? "") ? sp.from! : null, to: DAY.test(sp.to ?? "") ? sp.to! : null };
  }
  const cat = Number(sp.cat);
  return {
    preset,
    range,
    region: sp.region ?? "",
    city: sp.city ?? "",
    categoryId: Number.isInteger(cat) && cat > 0 ? cat : null,
  };
}

export function geoQuery(p: GeoParams, patch: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  const all: Record<string, string> = {
    p: p.preset === "all" ? "" : p.preset,
    from: p.preset === "custom" ? p.range.from ?? "" : "",
    to: p.preset === "custom" ? p.range.to ?? "" : "",
    region: p.region,
    city: p.city,
    cat: p.categoryId ? String(p.categoryId) : "",
    ...patch,
  };
  for (const [k, v] of Object.entries(all)) if (v) params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}
