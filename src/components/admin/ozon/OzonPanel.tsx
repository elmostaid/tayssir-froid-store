import { getOzonClient } from "@/lib/ozon";
import { canCreateForOrder, canCreateParcels, ozonMode } from "@/lib/ozon/config";
import {
  cityOptionsFor,
  describeDelivery,
  ensureCitiesSynced,
  getActiveShipment,
  loadOrderForShipping,
  shippingBlockers,
} from "@/lib/ozon/shipments";
import { OzonCreateForm } from "@/components/admin/ozon/OzonCreateForm";
import { OzonShipmentCard } from "@/components/admin/ozon/OzonShipmentCard";

/**
 * قسم «التوصيل عبر OzonExpress» في صفحة الطلبية. لا يظهر إطلاقاً حين
 * OZON_MODE=off (الافتراضي)، فالإنتاج لا يتغيّر حتى يُفعَّل الربط.
 */
export async function OzonPanel({ orderId, owner }: { orderId: number; owner: boolean }) {
  const mode = ozonMode();
  if (mode === "off") return null;
  const client = getOzonClient(mode);

  let body: React.ReactNode;
  try {
    body = await panelBody(orderId, owner, mode, client);
  } catch (error) {
    console.error("OzonPanel", error);
    body = <p className="text-sm text-amber-800">قسم OzonExpress غير متاح الآن (قاعدة البيانات). باقي الطلبية لا يتأثر.</p>;
  }
  return (
    <section className="mt-4 rounded-2xl border border-neutral-200 bg-white p-4" aria-labelledby="ozon-title">
      <h2 id="ozon-title" className="flex items-center gap-2 text-base font-bold text-neutral-800">
        التوصيل عبر OzonExpress
        {mode === "mock" && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">تجريبي</span>}
        {mode === "readonly" && <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-700">قراءة فقط</span>}
      </h2>
      <div className="mt-3">{body}</div>
    </section>
  );
}

async function panelBody(
  orderId: number,
  owner: boolean,
  mode: ReturnType<typeof ozonMode>,
  client: ReturnType<typeof getOzonClient>,
): Promise<React.ReactNode> {
  const order = await loadOrderForShipping(orderId);
  if (!order) return null;
  const shipment = await getActiveShipment(orderId);
  if (shipment) {
    return (
      <OzonShipmentCard
        shipment={shipment}
        orderStatus={order.status}
        actualDeliveryCostCents={order.actualDeliveryCostCents}
        owner={owner}
        canCreate={canCreateParcels(mode)}
        deliverySummary={describeDelivery(shipment)}
      />
    );
  }
  if (!owner) return <p className="text-sm text-neutral-500">لم تُنشأ طرود لهذه الطلبية بعد.</p>;
  if (!client || !canCreateParcels(mode)) {
    return (
      <p className="text-sm text-neutral-500">
        {mode === "readonly"
          ? (
              <>
                وضع القراءة فقط: لا يُنشأ أي طرد من هنا. فحص أي طرد برقمه من{" "}
                <a href="/admin/tools/ozon" className="font-semibold text-brand-turquoise-dark underline">
                  «فحص OzonExpress»
                </a>
                .
              </>
            )
          : `الإنشاء غير مفعّل في هذه البيئة (OZON_MODE=${mode}).`}
        {!client && mode !== "mock" && " مفاتيح OzonExpress غير مضبوطة."}
      </p>
    );
  }
  if (!canCreateForOrder(mode, order.orderNumber)) {
    return (
      <p className="text-sm text-neutral-600" data-pilot-locked>
        الإنشاء الحقيقي مقصور الآن على طلبيات التجربة المكتوبة في OZON_LIVE_ORDERS — {order.orderNumber} ليست منها.
      </p>
    );
  }
  const blockers = shippingBlockers(order);
  if (blockers.length > 0) {
    return (
      <div className="text-sm text-neutral-600">
        <p className="font-medium text-neutral-700">إنشاء الطرود متاح بعد تجهيز الطلبية:</p>
        <ul className="mt-1 list-inside list-disc text-xs">
          {blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </div>
    );
  }
  await ensureCitiesSynced(client);
  const { cities, suggestedIds, rememberedId } = await cityOptionsFor(order.customerCity);
  return (
    <OzonCreateForm
      orderId={orderId}
      orderCity={order.customerCity}
      totalCents={order.payableCents!}
      deliveryFeeCents={order.deliveryFeeCents}
      defaultParcels={order.cartonCount ?? 1}
      cities={cities}
      suggestedIds={suggestedIds}
      rememberedId={rememberedId}
      mockMode={mode === "mock"}
      liveMode={mode === "live"}
    />
  );
}
