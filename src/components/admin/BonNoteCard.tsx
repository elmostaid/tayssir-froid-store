"use client";

import { useActionState, useState } from "react";
import { updateBonNoteAction, type BonNoteState } from "@/app/admin/(protected)/orders/actions";

const initialState: BonNoteState = { error: null, savedAt: null };
const MAX = 500;

/**
 * «ملاحظة البون» (2026-12-01): نفس الملاحظة اللي كتبان فالبون تحت «ملاحظة
 * الزبون» فوق جدول المنتجات (أرقام الكروة، المراجع، المواصفات للعامل).
 * الزر ديما كاين، حتى بلا ملاحظة. منفصلة على الملاحظات الداخلية.
 */
export function BonNoteCard({ orderId, note }: { orderId: number; note: string | null }) {
  // مفتوح من بعد «تعديل»، وكيتسدّ وحدو ملي كيوصل جواب حفظ ناجح جديد.
  const [openedWith, setOpenedWith] = useState<BonNoteState | null>(null);
  const [value, setValue] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [state, formAction, isPending] = useActionState(updateBonNoteAction, initialState);
  const editing = openedWith !== null && !(state !== openedWith && state.savedAt !== null);

  const open = () => {
    setValue(note ?? "");
    setSubmitted(false);
    setOpenedWith(state);
  };

  return (
    <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/40 p-4" data-testid="bon-note-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-800">ملاحظة البون</h2>
        {!editing && (
          <button
            type="button"
            onClick={open}
            className="min-h-9 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:border-brand-turquoise hover:text-brand-turquoise-dark"
          >
            تعديل ملاحظة البون
          </button>
        )}
      </div>
      <p className="mt-1 text-[11px] text-neutral-500">
        كتبان فالبون تحت «ملاحظة الزبون» فوق المنتجات — للعامل اللي كيجمع السلعة.
      </p>

      {!editing ? (
        note ? (
          <p className="mt-2 whitespace-pre-wrap text-sm font-medium text-neutral-800" data-testid="bon-note-text">
            {note}
          </p>
        ) : (
          <p className="mt-2 text-sm text-neutral-500">ما كاينة حتى ملاحظة.</p>
        )
      ) : (
        <form action={formAction} onSubmit={() => setSubmitted(true)} className="mt-3">
          <input type="hidden" name="orderId" value={orderId} />
          <label htmlFor={`bon-note-${orderId}`} className="sr-only">
            ملاحظة البون
          </label>
          <textarea
            id={`bon-note-${orderId}`}
            name="note"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            maxLength={MAX}
            rows={4}
            placeholder="مثلاً: رقم الكروة، المرجع، المقاس… (خليها فارغة باش تمسح الملاحظة)"
            className="min-h-24 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-brand-turquoise focus:outline-none"
          />
          <p className="mt-1 text-left text-[11px] text-neutral-500" dir="ltr">
            {value.length} / {MAX}
          </p>
          {submitted && state.error && (
            <p role="alert" className="mt-1 text-xs font-semibold text-red-600">
              {state.error}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button
              type="submit"
              disabled={isPending}
              className="min-h-11 flex-1 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white disabled:opacity-60"
            >
              {isPending ? "كنحفظ…" : "حفظ"}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => setOpenedWith(null)}
              className="min-h-11 flex-1 rounded-lg border border-neutral-300 bg-white px-4 text-sm font-semibold text-neutral-700 disabled:opacity-60"
            >
              إلغاء
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
