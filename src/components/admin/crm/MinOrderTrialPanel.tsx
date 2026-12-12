"use client";

import { useActionState } from "react";
import { saveWebMinOrderTrialAction, type SettingsActionState } from "@/app/admin/(protected)/settings/actions";
import type { WebMinOrderTrial } from "@/lib/orders/minOrderTrial";

/**
 * تشغيل/إيقاف تجربة الحد الأدنى لطلبيات الموقع — نموذج منفصل بحفظ منفصل.
 * التشغيل يطلب تأكيداً صريحاً لأنه يغيّر ما يراه الزبون في صفحة إتمام الطلب.
 */
export function MinOrderTrialPanel({ trial, active, today }: { trial: WebMinOrderTrial; active: boolean; today: string }) {
  const [state, action, pending] = useActionState(saveWebMinOrderTrialAction, { error: null } as SettingsActionState);
  const input = "min-h-11 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm";
  return (
    <form
      action={action}
      onSubmit={(e) => {
        const form = e.currentTarget;
        const turningOn = (form.elements.namedItem("enabled") as HTMLInputElement).checked && !trial.enabled;
        if (turningOn && !window.confirm("تشغيل الحد الأدنى على الموقع الآن؟ سيمنع الزبائن من إرسال طلبية موقع أقل من المبلغ.")) {
          e.preventDefault();
        }
      }}
      className="flex flex-col gap-3"
    >
      <p className={`rounded-lg p-2 text-sm font-semibold ${active ? "bg-green-50 text-green-800" : "bg-neutral-100 text-neutral-700"}`}>
        الحالة الآن: {active ? `مفعّلة — ${trial.amountMad} درهم` : trial.enabled ? "مفعّلة لكن خارج مدتها" : "مطفأة"}
        {trial.startedOn && ` · من ${trial.startedOn}`}
        {trial.endsOn && ` إلى ${trial.endsOn}`}
      </p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={trial.enabled} className="h-5 w-5" />
        تفعيل الحد الأدنى لطلبيات الموقع
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="text-xs font-semibold text-neutral-700">
          المبلغ الأدنى لمجموع المنتجات (درهم)
          <input name="amountMad" inputMode="decimal" defaultValue={trial.amountMad} className={`${input} mt-1`} />
        </label>
        <label className="text-xs font-semibold text-neutral-700">
          يبدأ في (فارغ = اليوم)
          <input type="date" name="startedOn" defaultValue={trial.startedOn ?? ""} min={today} className={`${input} mt-1`} />
        </label>
        <label className="text-xs font-semibold text-neutral-700">
          ينتهي في (فارغ = بعد 4 أسابيع)
          <input type="date" name="endsOn" defaultValue={trial.endsOn ?? ""} className={`${input} mt-1`} />
        </label>
      </div>
      <p className="text-[11px] leading-relaxed text-neutral-500">
        يطبَّق على طلبيات الموقع وحدها. لا يمسّ الطلبيات اليدوية ولا طلبيات واتساب، ويبقى الحد الأدنى لكمية كل منتج كما هو.
        الزبون يرى المبلغ الناقص في صفحة إتمام الطلب، ويبقى زر واتساب متاحاً له.
      </p>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-brand-turquoise px-5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "جارٍ الحفظ…" : "حفظ التجربة"}
        </button>
        {state.error && <span className="text-xs font-semibold text-red-700">{state.error}</span>}
        {state.success && !state.error && <span className="text-xs font-semibold text-green-700">حُفظ.</span>}
      </div>
    </form>
  );
}
