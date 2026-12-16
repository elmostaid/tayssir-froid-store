import Link from "@/components/Link";
import { redirect } from "next/navigation";
import { getAdminUser } from "@/lib/auth/requireAdmin";
import {
  listRecentWhatsappInquiries,
  listWhatsappLeads,
  type WhatsappLeadStatus,
} from "@/lib/queries/whatsappLeads";
import { formatMad } from "@/lib/format";
import { ORDER_SOURCE_BADGE_CLASSES } from "@/lib/orders/orderSource";
import { CustomerContactButtons } from "@/components/admin/CustomerContactButtons";

export const dynamic = "force-dynamic";

export const metadata = { title: "طلبات واتساب" };

const STATUS_LABELS: Record<WhatsappLeadStatus, string> = {
  whatsapp_pending: "بانتظار بيانات الزبون",
  converted: "تحوَّل إلى طلب",
  abandoned: "متروك",
};

const STATUS_BADGE_CLASSES: Record<WhatsappLeadStatus, string> = {
  whatsapp_pending: "bg-amber-100 text-amber-700",
  converted: "bg-green-100 text-green-700",
  abandoned: "bg-neutral-100 text-neutral-600",
};

type Props = {
  searchParams: Promise<{ status?: string }>;
};

/**
 * سلات "أكمل الطلب عبر واتساب" التي وصلت قبل أن يُكمل الزبون بياناته —
 * كانت تضيع بالكامل دون أن تظهر هنا إطلاقاً (انظر lib/orders/createWhatsappLead.ts).
 * قسم منفصل عن /admin/orders عمداً: هذه ليست طلبات TF بعد، ولا يصحّ خلطها
 * بقائمة طلبات حقيقية بحالات ومخزون محجوز.
 */
export default async function WhatsappLeadsPage({ searchParams }: Props) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");

  const { status } = await searchParams;
  const validStatus =
    status === "whatsapp_pending" || status === "converted" || status === "abandoned"
      ? status
      : undefined;

  const [leads, inquiries] = await Promise.all([
    listWhatsappLeads({ status: validStatus }),
    listRecentWhatsappInquiries(),
  ]);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-neutral-800">طلبات واتساب</h1>
        <Link
          href="/admin/orders"
          className="min-h-9 rounded-full border border-neutral-300 px-3 py-1.5 text-xs font-semibold text-neutral-700"
        >
          رجوع للطلبات
        </Link>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-neutral-500">
        سلات ضغط عليها زبون زرّ &quot;أكمل الطلب عبر واتساب&quot; قبل أن يُكمل اسمه وهاتفه ومدينته في
        المحادثة. ليست طلبات TF بعد — لا حجز مخزون ولا Purchase — حتى تُحوَّل يدوياً إلى طلب.
      </p>

      <form action="/admin/orders/whatsapp" method="GET" className="mt-4 flex flex-wrap gap-2">
        <select
          name="status"
          defaultValue={validStatus ?? ""}
          className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">كل الحالات</option>
          {(Object.keys(STATUS_LABELS) as WhatsappLeadStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white"
        >
          فلترة
        </button>
      </form>

      <p className="mt-3 text-sm text-neutral-500">{leads.length} سلة</p>

      {leads.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-500">لا توجد سلات واتساب مطابقة.</p>
      ) : (
        <div className="mt-4 flex flex-col gap-2">
          {leads.map((lead) => (
            <div key={lead.id} className="rounded-xl border border-neutral-200 bg-white">
              <Link
                href={`/admin/orders/whatsapp/${lead.id}`}
                /* نفس سبب لائحة الطلبات: صفٌّ من لائحة، لا يُفتح منها إلا
                   القليل، وجلبها كلها مسبقاً يُكلّف نداء مصادقة لكل صفّ. */
                prefetch={false}
                className="flex items-start justify-between gap-3 p-4"
              >
                <div className="min-w-0 flex-1">
                  {/* flex-wrap: على الهاتف الشارات كتنزل لسطر جديد بدل ما تركب على الثمن. */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span dir="ltr" className="font-mono text-sm font-semibold text-neutral-800">
                      {lead.reference}
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${ORDER_SOURCE_BADGE_CLASSES.whatsapp}`}
                    >
                      واتساب
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${STATUS_BADGE_CLASSES[lead.status]}`}
                    >
                      {STATUS_LABELS[lead.status]}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-neutral-500">
                    {lead.customerPhone ? (
                      <span dir="ltr" className="font-mono font-semibold text-neutral-800">
                        {lead.customerPhone}
                      </span>
                    ) : (
                      "بلا هاتف"
                    )}
                    {" · "}
                    {lead.itemCount} منتجاً
                    {lead.convertedOrderId && (
                      <>
                        {" "}
                        · حُوِّل إلى الطلب رقم{" "}
                        <span dir="ltr" className="font-mono">
                          #{lead.convertedOrderId}
                        </span>
                      </>
                    )}
                  </p>
                </div>
                <div className="shrink-0 text-left text-sm font-semibold text-neutral-800">
                  {formatMad(Number(lead.itemsSubtotal))}
                  <p className="text-xs font-normal text-neutral-500">
                    {new Date(lead.createdAt).toLocaleString("ar-MA")}
                  </p>
                </div>
              </Link>
              {/* خارج الرابط: أزرار داخل <a> ما تصحّش. */}
              {lead.customerPhone && lead.status === "whatsapp_pending" && (
                <div className="border-t border-neutral-100 px-4 py-2">
                  <CustomerContactButtons
                    size="sm"
                    phone={lead.customerPhone}
                    message={`السلام عليكم، معاك Tayssir Froid بخصوص الطلب ديالك ${lead.reference} من الموقع.`}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* استفسارات «استفسار» وأيقونات المنتجات (Q-). المرجع يُلصق في خانة
          «مرجع المحادثة» عند إنشاء الطلبية اليدوية؛ هذه اللائحة لمن حذف
          الزبون المرجع من رسالته: الوقت والصفحة والمنتج تكفي للمطابقة. */}
      <h2 className="mt-8 text-base font-bold text-neutral-800">استفسارات واتساب</h2>
      <p className="mt-1 text-xs text-neutral-500">
        آخر {inquiries.length} استفساراً. الصق المرجع في «مرجع المحادثة» عند تسجيل الطلبية — القناة
        تبقى واتساب، والمرجع يربطها بالزيارة التي جاءت منها.
      </p>
      {inquiries.length === 0 ? (
        <p className="mt-3 text-sm text-neutral-500">لا استفسارات بعد.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-neutral-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-neutral-50 text-neutral-600">
              <tr>
                <th className="p-2 text-right">المرجع</th>
                <th className="p-2 text-right">الوقت</th>
                <th className="p-2 text-right">الصفحة / المنتج</th>
                <th className="p-2 text-right">الحملة</th>
                <th className="p-2 text-right">موافقة</th>
                <th className="p-2 text-right">الطلبية</th>
              </tr>
            </thead>
            <tbody>
              {inquiries.map((q) => (
                <tr key={q.reference} className="border-t border-neutral-100">
                  <td className="p-2 font-mono" dir="ltr">
                    {q.reference}
                  </td>
                  <td className="p-2 whitespace-nowrap">{new Date(q.createdAt).toLocaleString("ar-MA")}</td>
                  <td className="p-2" dir="ltr">
                    {q.productSku ?? q.pagePath ?? "—"}
                  </td>
                  <td className="p-2" dir="ltr">
                    {q.utmCampaign ?? "—"}
                  </td>
                  <td className="p-2">{q.adConsent === "granted" ? "نعم" : q.adConsent === "denied" ? "رفض" : "—"}</td>
                  <td className="p-2">
                    {q.convertedOrderId ? (
                      <Link href={`/admin/orders/${q.convertedOrderId}`} prefetch={false} className="font-mono underline" dir="ltr">
                        {q.convertedOrderNumber ?? `#${q.convertedOrderId}`}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
