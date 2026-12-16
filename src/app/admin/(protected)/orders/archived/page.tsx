import Link from "@/components/Link";
import { redirect } from "next/navigation";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { listAdminOrders } from "@/lib/queries/adminOrders";
import { formatMad } from "@/lib/format";
import { isPayableTotalFinal, orderPayableTotal } from "@/lib/orders/orderTotals";
import { loadSection } from "@/lib/admin/sectionData";
import { SectionUnavailable } from "@/components/admin/SectionUnavailable";
import { OrdersBulkList } from "@/components/admin/OrdersBulkList";

export const dynamic = "force-dynamic";

export const metadata = { title: "الطلبيات المؤرشفة" };

type Props = {
  searchParams: Promise<{ q?: string; city?: string; from?: string; to?: string }>;
};

/**
 * الطلبيات المؤرشفة: ملغاة أُخفيت من القائمة اليومية. تبقى كاملة في القاعدة
 * وفي كل التقارير. الإخراج من الأرشيف يعيدها إلى القائمة دون تغيير حالتها.
 */
export default async function ArchivedOrdersPage({ searchParams }: Props) {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  const owner = isOwnerAdmin(admin);
  const { q, city, from, to } = await searchParams;

  const result = await loadSection(
    () => listAdminOrders({ archived: true, query: q, city, dateFrom: from, dateTo: to }),
    "orders.archived"
  );
  const orders = result.ok ? result.value : null;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold text-neutral-800">الطلبيات المؤرشفة</h1>
        <Link href="/admin/orders" className="min-h-9 rounded-full border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-600">
          ← رجوع إلى الطلبات
        </Link>
      </div>
      <p className="mt-1 text-xs text-neutral-500">
        طلبيات ملغاة أُخفيت من القائمة اليومية. لم يُحذف منها شيء، وتبقى محسوبة في التقارير.
      </p>

      <form action="/admin/orders/archived" method="GET" className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="رقم الطلب، الهاتف أو اسم الزبون"
          className="min-h-11 flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-brand-turquoise focus:outline-none"
        />
        <input type="text" name="city" defaultValue={city} placeholder="المدينة" className="min-h-11 w-32 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <input type="date" name="from" defaultValue={from} aria-label="من تاريخ الإنشاء" className="min-h-11 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <input type="date" name="to" defaultValue={to} aria-label="إلى تاريخ الإنشاء" className="min-h-11 rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
        <button type="submit" className="min-h-11 rounded-lg bg-brand-turquoise px-4 text-sm font-semibold text-white">
          فلترة
        </button>
      </form>

      {orders !== null && <p className="mt-3 text-sm text-neutral-500">{orders.length} طلبية مؤرشفة</p>}

      {orders === null ? (
        <SectionUnavailable label="الطلبيات المؤرشفة" />
      ) : orders.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-500">لا توجد طلبيات مؤرشفة مطابقة.</p>
      ) : (
        <OrdersBulkList
          owner={owner}
          mode="archived"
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
