"use client";

import { useActionState } from "react";
import { decidePlaceAction, type GeoActionState } from "@/app/admin/(protected)/geography/actions";

type Option = { code: string; label: string };

/** قرار واحد: هذه الكتابة = هذا المكان، أو «غير معروفة»، أو إلغاء القرار. */
export function PlaceDecisionForm({
  raw,
  suggestions,
  groups,
  decided,
}: {
  raw: string;
  suggestions: Option[];
  groups: { region: string; options: Option[] }[];
  decided: boolean;
}) {
  const [state, action, pending] = useActionState(decidePlaceAction, { error: null } as GeoActionState);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="raw" value={raw} />
      <select name="choice" required defaultValue="" className="min-h-11 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white px-2 text-sm" aria-label="المكان الصحيح">
        <option value="" disabled>اختر المكان الصحيح…</option>
        {suggestions.length > 0 && (
          <optgroup label="مقترحات">
            {suggestions.map((o) => <option key={`s-${o.code}`} value={o.code}>{o.label}</option>)}
          </optgroup>
        )}
        <option value="__unknown">لا يمكن تحديدها (تبقى غير محدّدة)</option>
        {decided && <option value="__clear">إلغاء القرار (العودة للقراءة التلقائية)</option>}
        {groups.map((g) => (
          <optgroup key={g.region} label={g.region}>
            {g.options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
          </optgroup>
        ))}
      </select>
      <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white disabled:opacity-60">
        {pending ? "…" : "حفظ"}
      </button>
      {state.error && <p className="w-full text-xs font-semibold text-red-700">{state.error}</p>}
      {state.savedAt && !state.error && <p className="w-full text-xs font-semibold text-green-700">حُفظ القرار. العنوان الأصلي لم يتغير.</p>}
    </form>
  );
}
