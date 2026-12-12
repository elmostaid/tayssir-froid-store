"use client";

import { useActionState } from "react";
import { setExpenseMonthClosedAction, type ExpenseFormState } from "@/app/admin/(protected)/expenses/actions";

export function MonthCloseButton({ month, closed }: { month: string; closed: boolean }) {
  const [state, action, pending] = useActionState(setExpenseMonthClosedAction, { error: null } as ExpenseFormState);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        const msg = closed
          ? "إعادة فتح مصاريف هذا الشهر؟ سيعود الربح «غير نهائي»."
          : "تأكيد: كل مصاريف هذا الشهر مسجّلة (إشهار، كراء، أجور، تغليف، اشتراكات…)؟";
        if (!window.confirm(msg)) e.preventDefault();
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="month" value={month} />
      <input type="hidden" name="close" value={closed ? "0" : "1"} />
      <button
        type="submit"
        disabled={pending}
        className={`min-h-11 rounded-lg px-4 text-sm font-semibold disabled:opacity-60 ${closed ? "border border-neutral-300 text-neutral-700" : "bg-green-700 text-white"}`}
      >
        {closed ? "إعادة فتح مصاريف الشهر" : "مصاريف هذا الشهر مكتملة"}
      </button>
      {state.error && <span className="text-xs font-semibold text-red-700">{state.error}</span>}
    </form>
  );
}
