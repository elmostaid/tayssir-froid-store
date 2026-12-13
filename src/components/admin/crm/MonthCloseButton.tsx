"use client";

import { useActionState } from "react";
import { setExpenseMonthClosedAction, type ExpenseFormState } from "@/app/admin/(protected)/expenses/actions";
import { expenseCategoryLabel } from "@/lib/expenses/expenseCategories";

/**
 * «مصاريف هذا الشهر مكتملة». كل تصنيف أساسي بلا مصروف يحتاج تأكيداً صريحاً
 * أنه فارغ فعلاً، والخادم يرفض الإقفال بدونه (setMonthClosed).
 */
export function MonthCloseButton({ month, closed, missing = [] }: { month: string; closed: boolean; missing?: string[] }) {
  const [state, action, pending] = useActionState(setExpenseMonthClosedAction, { error: null } as ExpenseFormState);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        const msg = closed
          ? "إعادة فتح مصاريف هذا الشهر؟ سيعود الربح «غير نهائي»."
          : "تأكيد: كل مصاريف هذا الشهر مسجّلة (إشهار، كراء، أجور، تغليف، اشتراكات، ضرائب…)؟";
        if (!window.confirm(msg)) e.preventDefault();
      }}
      className="space-y-2"
    >
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="close" value={closed ? "0" : "1"} />
      {!closed && missing.length > 0 && (
        <fieldset className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
          <legend className="px-1 font-semibold">قبل الإقفال: هذه التصنيفات بلا أي مصروف</legend>
          <p className="mb-1">سجّل مصروفها أولاً. لا تؤكّد إلا إذا لم يكن هناك مصروف فعلاً هذا الشهر.</p>
          {missing.map((c) => (
            <label key={c} className="flex min-h-9 items-center gap-2">
              <input type="checkbox" name="confirmEmpty" value={c} className="h-5 w-5" />
              <span>أؤكد: لا يوجد مصروف «{expenseCategoryLabel(c)}» هذا الشهر</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={pending}
          className={`min-h-11 rounded-lg px-4 text-sm font-semibold disabled:opacity-60 ${closed ? "border border-neutral-300 text-neutral-700" : "bg-green-700 text-white"}`}
        >
          {closed ? "إعادة فتح مصاريف الشهر" : "مصاريف هذا الشهر مكتملة"}
        </button>
        {state.error && <span role="alert" className="text-xs font-semibold text-red-700">{state.error}</span>}
      </div>
    </form>
  );
}
