import { toLocalMoroccanPhone } from "@/lib/phone";

/**
 * مفتاح الزبون: رقمه المغربي الموحّد «0XXXXXXXXX».
 *
 * لا جدول زبائن يُنسخ إليه شيء — الزبون هو كل الطلبيات التي تحمل نفس
 * المفتاح. «0612345678» و«+212612345678» و«06 12 34 56 78» زبون واحد.
 * الرقم غير الصالح لا مفتاح له (null): لا يُدمج مع أي أحد، ويظهر منفصلاً.
 *
 * التشابه (رقم واحد مختلف) **لا** يُدمج أبداً هنا — هذا قرار بشري.
 */
export function phoneKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return toLocalMoroccanPhone(raw);
}

export const PHONE_KEY_RE = /^0[5-7]\d{8}$/;

export function isPhoneKey(value: unknown): value is string {
  return typeof value === "string" && PHONE_KEY_RE.test(value);
}

/** آخر أربعة أرقام — للعرض المقنَّع في القوائم والتقارير والتصدير. */
export function maskPhoneKey(key: string): string {
  return `…${key.slice(-4)}`;
}
