import Link from "@/components/Link";
import { redirect } from "next/navigation";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { countArchivedOrders, listAdminOrders, ORDER_STATUSES, type OrderStatus } from "@/lib/queries/adminOrders";
import { ORDER_STATUS_LABELS } from "@/lib/orders/orderStatus";
import { formatMad } from "@/lib/format";
import { isPayableTotalFinal, orderPayableTotal } from "@/lib/orders/orderTotals";
import { countPendingWhatsappLeads } from "@/lib/queries/whatsappLeads";
import { loadSection } from "@/lib/admin/sectionData";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { OrdersBulkList } from "@/components/admin/OrdersBulkList";
import { UNCONFIRMED_AGE_OPTIONS, ageHours } from "@/lib/orders/bulkOrders.shared";

export const dynamic = "force-dynamic";

export const metadata = { title: "الطلبات" };

type Props = {
  searchParams: Promise<{ q?: string; status?: string; city?: string; from?: string; to?: string; age?: string }>;
};

export default async function AdminOrdersPage({ searchParams }: Props) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  const owner = isOwnerAdmin(admin);

  const { q, status, city, from, to, age } = await searchParams;
  const validStatus: OrderStatus | "unconfirmed" | undefined =
    status === "unconfirmed" ? "unconfirmed" : ORDER_STATUSES.includes(status as OrderStatus) ? (status as OrderStatus) : undefined;
  const olderThanHours = ageHours(age);

  // ثلاثة استعلامات، في حدّ التزامن. فشل أيٍّ منها يُسقط قسمه وحده، ولا
  // يُعرَض «0 طلب» أو قائمة فارغة في مكان قائمة لم تصل.
  const [ordersResult, pendingWhatsappLeadsResult, archivedCountResult] = await Promise.all([
    loadSection(
      () =>
        listAdminOrders({
          query: q,
          status: validStatus,
          city,
          dateFrom: from,
          dateTo: to,
          unconfirmedOlderThanHours: olderThanHours,
        }),
      "orders.list"
    ),
    loadSection(() => countPendingWhatsappLeads(), "orders.pendingWhatsappLeads"),
    loadSection(() => countArchivedOrders(), "orders.archivedCount"),
  ]);
  const archivedCount = archivedCountResult.ok ? archivedCountResult.value : null;

  const orders = ordersResult.ok ? ordersResult.value : null;
  const pendingWhatsappLeads = pendingWhatsappLeadsResult.ok
    ? pendingWhatsappLeadsResult.value
    : null;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-neutral-800">الطلبات</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/orders/archived"
            className="flex min-h-9 items-center gap-1.5 rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-600"
          >
            الأرشيف{archivedCount !== null ? ` (${archivedCount})` : ""}
          </Link>
          <Link
            href="/admin/orders/whatsapp"
            className="flex min-h-9 items-center gap-1.5 rounded-full border border-green-300 bg-green-50 px-3 py-1.5 text-xs font-semibold text-green-700"
          >
            طلبات واتساب
            {pendingWhatsappLeads !== null && pendingWhatsappLeads > 0 && (
              <span className="rounded-full bg-green-600 px-1.5 py-0.5 text-[10px] text-white">
                {pendingWhatsappLeads}
              </span>
            )}
          </Link>
          {owner && (
            <Link
              href="/admin/orders/new"
              className="min-h-11 rounded-full bg-brand-orange px-4 py-2 text-sm font-semibold text-white"
            >
              + إضافة طلب يدوي / واتساب
            </Link>
          )}
        </div>
      </div>

      <form action="/admin/orders" method="GET" className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="رقم الطلب، الهاتف أو اسم الزبون"
          className="min-h-11 flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-brand-turquoise focus:outline-none"
        />
        <select
          name="status"
          defaultValue={validStatus ?? ""}
          className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">كل الحالات</option>
          <option value="unconfirmed">كل غير المؤكدة</option>
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ORDER_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
        <select
          name="age"
          defaultValue={olderThanHours ? age : ""}
          aria-label="غير مؤكدة منذ"
          className="min-h-11 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
        >
          <option value="">غير مؤكدة منذ…</option>
          {UNCONFIRMED_AGE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          name="city"
          defaultValue={city}
          placeholder="المدينة"
          className="min-h-11 w-32 rounded-lg border border-neutral-300 px-3 py-2 text-sm"
        />
        <input type="date" name="from" defaultValue={from} className="min-h-11 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <input type="date" name="to" defaultValue={to} className="min-h-11 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <button type="submit" className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white">
          فلترة
        </button>
      </form>

      {orders !== null && <p className="mt-3 text-sm text-neutral-500">{orders.length} طلب</p>}

      {orders === null ? (
        <SectionUnavailable label="قائمة الطلبات" />
      ) : orders.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-500">لا توجد طلبات مطابقة.</p>
      ) : (
        <OrdersBulkList
          owner={owner}
          mode="active"
          orders={orders.map((order) => ({
            id: order.id,
            orderNumber: order.orderNumber,
            status: order.status,
            source: order.source,
            customerName: order.customerName,
            customerCity: order.customerCity,
            customerPhone: order.customerPhone,
            totalLabel: formatMad(orderPayableTotal(order)),
            totalPending: !isPayableTotalFinal(order),
            createdAt: order.createdAt,
            archivedAt: order.archivedAt ?? null,
            cancellationReason: order.cancellationReason ?? null,
          }))}
        />
      )}
    </div>
  );
}
