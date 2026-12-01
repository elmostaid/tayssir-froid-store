"use client";

import { useActionState, useState } from "react";
import {
  updateOrderCustomerAction,
  type OrderCustomerState,
} from "@/app/admin/(protected)/orders/actions";
import { customerAddressOrNull, displayCustomerAddress } from "@/lib/orders/customerAddress";

const initialState: OrderCustomerState = { error: null, fieldErrors: {}, savedAt: null };

/**
 * بطاقة «بيانات الزبون» فصفحة الطلبية، مع «تعديل بيانات الزبون» (2026-12-01).
 * التعديل كيمسّ غير الاسم والهاتف والمدينة والعنوان — انظر updateOrderCustomer.
 */
export function CustomerInfoCard({
  orderId,
  customerName,
  customerPhone,
  customerCity,
  customerAddress,
  customerNotes,
  createdAt,
}: {
  orderId: number;
  customerName: string;
  customerPhone: string;
  customerCity: string;
  customerAddress: string | null;
  customerNotes: string | null;
  createdAt: string;
}) {
  // النموذج مفتوح من بعد ما تضغط «تعديل»، وكيتسدّ وحدو ملي كيوصل جواب حفظ
  // ناجح جديد (جواب ماشي هو اللي كان ملي تحلّ): بلا useEffect وبلا ساعة.
  const [openedWith, setOpenedWith] = useState<OrderCustomerState | null>(null);
  const [submitted, setSubmitted] = useState(false);
  // خانات مضبوطة (controlled): React كيفرّغ النموذج من بعد كل إرسال، وبلا هادي
  // كانت كتابة المدير كتضيع ملي يكون الرقم غالط.
  const [values, setValues] = useState({ fullName: "", phone: "", city: "", address: "" });
  const [state, formAction, isPending] = useActionState(updateOrderCustomerAction, initialState);
  const editing = openedWith !== null && !(state !== openedWith && state.savedAt !== null);
  const errors = submitted ? state.fieldErrors : {};
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: event.target.value }));
  const open = () => {
    setValues({
      fullName: customerName,
      phone: customerPhone,
      city: customerCity,
      address: customerAddressOrNull(customerAddress) ?? "",
    });
    setSubmitted(false);
    setOpenedWith(state);
  };


  const input =
    "mt-1 min-h-11 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-brand-turquoise focus:outline-none";
  const fieldError = (name: string) =>
    errors[name] ? (
      <p id={`customer-${name}-error`} className="mt-1 text-xs font-semibold text-red-600">
        {errors[name]}
      </p>
    ) : null;

  return (
    <div className="mt-4 rounded-xl border border-neutral-200 bg-white p-4" data-testid="customer-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-800">بيانات الزبون</h2>
        {!editing && (
          <button
            type="button"
            onClick={open}
            className="min-h-9 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:border-brand-turquoise hover:text-brand-turquoise-dark"
          >
            تعديل بيانات الزبون
          </button>
        )}
      </div>

      {!editing ? (
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
          <div>
            <dt className="text-neutral-500">الاسم</dt>
            <dd className="font-medium text-neutral-800">{customerName}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">الهاتف</dt>
            <dd dir="ltr" className="font-medium text-neutral-800">{customerPhone}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">المدينة</dt>
            <dd className="font-medium text-neutral-800">{customerCity}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">التاريخ والساعة</dt>
            <dd className="font-medium text-neutral-800">{new Date(createdAt).toLocaleString("ar-MA")}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-neutral-500">العنوان</dt>
            <dd className="font-medium text-neutral-800">{displayCustomerAddress(customerAddress)}</dd>
          </div>
          {customerNotes && (
            <div className="col-span-2">
              <dt className="text-neutral-500">ملاحظة الزبون</dt>
              <dd className="font-medium text-neutral-800">{customerNotes}</dd>
            </div>
          )}
        </dl>
      ) : (
        // كل فتحة كتبدا من القيم الحالية (open)، ماشي من كتابة ملغاة قبل.
        <form
          action={formAction}
          onSubmit={() => setSubmitted(true)}
          className="mt-3 grid gap-3 sm:grid-cols-2"
          noValidate
        >
          <input type="hidden" name="orderId" value={orderId} />
          <label className="text-sm text-neutral-600">
            الاسم
            <input
              name="fullName"
              value={values.fullName}
              onChange={set("fullName")}
              required
              maxLength={100}
              autoComplete="off"
              aria-invalid={errors.fullName ? true : undefined}
              aria-describedby={errors.fullName ? "customer-fullName-error" : undefined}
              className={input}
            />
            {fieldError("fullName")}
          </label>
          <label className="text-sm text-neutral-600">
            الهاتف
            <input
              name="phone"
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={values.phone}
              onChange={set("phone")}
              required
              autoComplete="off"
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? "customer-phone-error" : undefined}
              className={`${input} text-left`}
            />
            {fieldError("phone")}
          </label>
          <label className="text-sm text-neutral-600">
            المدينة
            <input
              name="city"
              value={values.city}
              onChange={set("city")}
              required
              maxLength={100}
              autoComplete="off"
              aria-invalid={errors.city ? true : undefined}
              aria-describedby={errors.city ? "customer-city-error" : undefined}
              className={input}
            />
            {fieldError("city")}
          </label>
          <label className="text-sm text-neutral-600 sm:col-span-2">
            العنوان
            <textarea
              name="address"
              value={values.address}
              onChange={set("address")}
              placeholder="غير محدد — زيد العنوان إلا عطاه الزبون"
              maxLength={300}
              rows={2}
              aria-invalid={errors.address ? true : undefined}
              aria-describedby={errors.address ? "customer-address-error" : undefined}
              className={input}
            />
            {fieldError("address")}
          </label>
          {submitted && state.error && (
            <p role="alert" className="text-xs font-semibold text-red-600 sm:col-span-2">
              {state.error}
            </p>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <button
              type="submit"
              disabled={isPending}
              className="min-h-11 flex-1 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white disabled:opacity-60"
            >
              {isPending ? "كنحفظ…" : "حفظ التعديلات"}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => setOpenedWith(null)}
              className="min-h-11 flex-1 rounded-lg border border-neutral-300 px-4 text-sm font-semibold text-neutral-700 disabled:opacity-60"
            >
              إلغاء
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
