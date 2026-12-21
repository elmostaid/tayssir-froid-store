import { formatMad } from "@/lib/format";

/**
 * توزيع مبلغ التحصيل على الكرطونات — دوال خالصة، بالسنتيم.
 *
 * القاعدة الصلبة: مجموع تحصيل الكرطونات = المبلغ المطلوب من الزبون، بالسنتيم
 * بالضبط. أي فرق يمنع الإنشاء.
 */

/**
 * بالتساوي بالدرهم الكامل، والباقي (دراهم وسنتيمات) على الكرطونة 1.
 * 5000 على 5 ← 1000 × 5. و1001 على 3 ← 335 + 333 + 333.
 */
export function equalSplitCents(totalCents: number, parcels: number): number[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new Error("مبلغ غير صالح");
  if (!Number.isInteger(parcels) || parcels < 1) throw new Error("عدد كرطونات غير صالح");
  const baseDirhams = Math.floor(totalCents / 100 / parcels);
  const amounts = Array.from({ length: parcels }, () => baseDirhams * 100);
  amounts[0] += totalCents - baseDirhams * 100 * parcels;
  return amounts;
}

export type SplitCheck = { ok: true } | { ok: false; message: string };

export function checkSplit(totalCents: number, amountsCents: number[]): SplitCheck {
  if (amountsCents.length === 0) return { ok: false, message: "لا كرطونة." };
  if (amountsCents.some((a) => !Number.isInteger(a) || a < 0)) {
    return { ok: false, message: "كل مبلغ يجب أن يكون رقماً موجباً أو صفراً." };
  }
  const sum = amountsCents.reduce((s, a) => s + a, 0);
  if (sum !== totalCents) {
    const diff = (totalCents - sum) / 100;
    return {
      ok: false,
      message: `مجموع الكرطونات ${formatDh(sum)} لا يساوي المبلغ المطلوب ${formatDh(totalCents)} (${diff > 0 ? "ناقص" : "زائد"} ${formatDh(Math.abs(totalCents - sum))}).`,
    };
  }
  return { ok: true };
}

/**
 * القيمة المصرَّح بها — توثيق OzonExpress: «requis si prix vide, 0 ou > 5000
 * (min: 50)». كرطونة بتحصيل 0 تُصرَّح بنصيبها من قيمة السلع (50 درهماً على
 * الأقل)، وكرطونة فوق 5000 تُصرَّح بمبلغها نفسه. غير ذلك: لا حاجة لها.
 */
export function declaredValueCents(codCents: number, goodsShareCents: number): number | null {
  if (codCents > 500_000) return Math.ceil(codCents / 100) * 100;
  if (codCents === 0) return Math.max(5_000, Math.ceil(goodsShareCents / 100) * 100);
  return null;
}

export function toCents(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  return Math.round(Number(value) * 100);
}

/** نفس تنسيق المبالغ في باقي اللوحة (formatMad)، من السنتيم. */
export function formatDh(cents: number): string {
  return formatMad(cents / 100);
}
