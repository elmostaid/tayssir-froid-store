/**
 * حالات OzonExpress (نص فرنسي حرّ) ← فئة ثابتة عندنا. خالص، آمن للمتصفح.
 *
 * الفئة للعرض والتنبيه فقط: **لا تغيّر حالة الطلبية**. «تم الإرسال» و«راجع»
 * يبقيان قرار المالك (الثانية تُرجع المخزون).
 */
export type OzonStatusCategory =
  | "new"
  | "picked_up"
  | "in_transit"
  | "delivered"
  | "refused"
  | "returned"
  | "problem"
  | "cancelled"
  | "other";

const RULES: [RegExp, OzonStatusCategory][] = [
  [/annul/, "cancelled"],
  [/refus/, "refused"],
  [/retour|retourn|return/, "returned"],
  [/livre(?!ur)|delivered/, "delivered"],
  [/pas de reponse|injoignable|numero (errone|incorrect)|adresse (introuvable|incorrecte)|report|probleme/, "problem"],
  [/ramass|recu|pickup|picked/, "picked_up"],
  [/en cours|expedi|distribution|transit|arrive|envoy|livreur/, "in_transit"],
  [/nouveau|cree|new|attente/, "new"],
];

export function mapOzonStatus(raw: string | null | undefined): OzonStatusCategory {
  if (!raw) return "other";
  const s = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, category] of RULES) if (re.test(s)) return category;
  return "other";
}

export const OZON_STATUS_LABELS: Record<OzonStatusCategory, string> = {
  new: "مسجّل — لم يُستلم بعد",
  picked_up: "استلمه OzonExpress",
  in_transit: "في الطريق",
  delivered: "سُلّم",
  refused: "رفضه الزبون",
  returned: "راجع",
  problem: "يحتاج متابعة",
  cancelled: "ملغى عند OzonExpress",
  other: "حالة أخرى",
};

export const OZON_STATUS_CLASSES: Record<OzonStatusCategory, string> = {
  new: "bg-neutral-100 text-neutral-700",
  picked_up: "bg-sky-100 text-sky-700",
  in_transit: "bg-indigo-100 text-indigo-700",
  delivered: "bg-green-100 text-green-700",
  refused: "bg-red-100 text-red-700",
  returned: "bg-purple-100 text-purple-700",
  problem: "bg-amber-100 text-amber-800",
  cancelled: "bg-red-100 text-red-700",
  other: "bg-neutral-100 text-neutral-600",
};

/** حالة نهائية: لا داعي لتتبعها بعد. */
export function isFinalOzonStatus(category: OzonStatusCategory | null): boolean {
  return category === "delivered" || category === "returned" || category === "cancelled";
}
