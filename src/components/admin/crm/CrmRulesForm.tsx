"use client";

import { useActionState } from "react";
import { saveCrmRulesAction, type CrmActionState } from "@/app/admin/(protected)/customers/actions";
import type { CrmRules } from "@/lib/crm/rules";

/** معايير تصنيف الزبائن والفرص — قابلة للتعديل، بقيم الدراسة افتراضياً. */
export function CrmRulesForm({ rules, labels, defaults }: { rules: CrmRules; labels: Record<keyof CrmRules, string>; defaults: CrmRules }) {
  const [state, action, pending] = useActionState(saveCrmRulesAction, { error: null } as CrmActionState);
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(Object.keys(labels) as (keyof CrmRules)[]).map((k) => (
          <label key={k} className="text-xs text-neutral-700">
            {labels[k]}
            <input
              name={k}
              inputMode="decimal"
              defaultValue={rules[k]}
              className="mt-1 min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm tabular-nums"
            />
            {rules[k] !== defaults[k] && <span className="text-[10px] text-neutral-500">الافتراضي: {defaults[k]}</span>}
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand-turquoise px-5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "جارٍ الحفظ…" : "حفظ المعايير"}
        </button>
        {state.error && <span className="text-xs font-semibold text-red-700">{state.error}</span>}
        {state.savedAt && !state.error && <span className="text-xs font-semibold text-green-700">حُفظت. التصنيفات تُحدَّث فوراً.</span>}
      </div>
    </form>
  );
}
