import { sql } from "@/lib/db";

/**
 * «ملاحظة البون» — 2026-12-01.
 *
 * نفس الحقل اللي كيتكتب ملي كتسجل الطلبية (`orders.customer_notes`)، واللي
 * كيبان فالبون تحت «ملاحظة الزبون» فوق جدول المنتجات: أرقام الكروة،
 * المراجع، المواصفات للعامل اللي كيجمع السلعة. هنا غير كتزاد، تتبدل ولا
 * تتمسح من بعد. ماشي الملاحظات الداخلية (سطور order_status_history).
 *
 * كيمسّ غير هاد العمود: لا الحالة، لا السطور، لا الأثمنة، لا المخزون، لا
 * التكاليف، لا التسويات، ولا حتى نداء لـMeta. البون PDF ونسخة HTML و«نسخ
 * البون» و«نسخ معلومات التوصيل» كيقراو نفس العمود، فكيتحدّثو وحدهم.
 *
 * السجل: سطر فـorder_status_history بنفس الحالة، فيه القديمة والجديدة،
 * شكون، وإمتى.
 */

export const BON_NOTE_MAX = 500;
const EMPTY_LABEL = "بلا ملاحظة";

export type UpdateBonNoteResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: string };

/** فارغة (ولا غير فراغات) = حذف الملاحظة (NULL). السطور الجديدة كتبقى. */
export function normalizeBonNote(raw: string): string | null {
  const trimmed = raw.replace(/\r\n/g, "\n").trim();
  return trimmed ? trimmed : null;
}

export async function updateOrderBonNote(input: {
  orderId: number;
  note: string;
  actor: string;
}): Promise<UpdateBonNoteResult> {
  const next = normalizeBonNote(input.note);
  if (next !== null && next.length > BON_NOTE_MAX) {
    return { ok: false, error: `الملاحظة طويلة بزاف (${BON_NOTE_MAX} حرف كحد أقصى).` };
  }

  return sql.begin(async (trx) => {
    const rows = await trx<{ status: string; customer_notes: string | null }[]>`
      select status, customer_notes from public.orders where id = ${input.orderId} for update
    `;
    const current = rows[0];
    if (!current) return { ok: false as const, error: "الطلبية غير موجودة." };

    const before = normalizeBonNote(current.customer_notes ?? "");
    if (before === next) return { ok: true as const, changed: false };

    await trx`update public.orders set customer_notes = ${next} where id = ${input.orderId}`;

    const verb = before === null ? "إضافة ملاحظة البون" : next === null ? "حذف ملاحظة البون" : "تعديل ملاحظة البون";
    const note = `${verb}: «${before ?? EMPTY_LABEL}» ← «${next ?? EMPTY_LABEL}»`;
    await trx`
      insert into public.order_status_history (order_id, status, note, changed_by)
      values (${input.orderId}, ${current.status}, ${note}, ${input.actor})
    `;
    return { ok: true as const, changed: true };
  });
}
