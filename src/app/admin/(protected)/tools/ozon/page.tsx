import { redirect } from "next/navigation";
import { getAdminUser, isOwnerAdmin } from "@/lib/auth/requireAdmin";
import { ALL_ELIGIBLE_ORDERS, canCreateParcels, livePilotOrders, ozonCredentials, ozonMode } from "@/lib/ozon/config";
import { OzonInspectForm } from "@/components/admin/ozon/OzonInspectForm";

export const dynamic = "force-dynamic";

export const metadata = { title: "فحص OzonExpress" };

const MODE_TEXT = {
  off: "مطفأ — لا اتصال",
  mock: "تجريبي — OzonExpress وهمي",
  readonly: "قراءة فقط — اتصال حقيقي، بلا أي إنشاء",
  live: "حقيقي — الإنشاء مسموح لطلبيات التجربة فقط",
} as const;

export default async function OzonToolPage() {
  const admin = await getAdminUser();
  if (!admin) redirect("/admin/login");
  if (!isOwnerAdmin(admin)) redirect("/admin/orders");

  const mode = ozonMode();
  const keys = ozonCredentials() !== null;
  const pilot = livePilotOrders();
  const env = process.env.VERCEL_ENV ?? "local";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-xl font-bold text-neutral-800">فحص OzonExpress (قراءة فقط)</h1>
      <p className="mt-2 text-sm leading-relaxed text-neutral-600">
        يقرأ معلومات وتتبع طرد واحد برقمه — حتى طرد قديم أُنشئ من لوحة OzonExpress. لا يُنشئ ولا يعدّل أي شيء، لا عند
        OzonExpress ولا في الطلبيات.
      </p>

      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl border border-neutral-200 bg-white p-4 text-sm" data-ozon-status>
        <dt className="text-neutral-500">البيئة</dt>
        <dd className="font-semibold" dir="ltr">{env}</dd>
        <dt className="text-neutral-500">الوضع</dt>
        <dd className="font-semibold">
          {MODE_TEXT[mode]} <span className="text-xs text-neutral-500" dir="ltr">(OZON_MODE={mode})</span>
        </dd>
        <dt className="text-neutral-500">المفاتيح</dt>
        <dd className={`font-semibold ${keys ? "text-green-700" : "text-amber-700"}`} data-keys={keys ? "set" : "missing"}>
          {keys ? "مضبوطة ✓ (لا تُعرض قيمتها أبداً)" : "غير مضبوطة"}
        </dd>
        <dt className="text-neutral-500">إنشاء طرود</dt>
        <dd className="font-semibold">
          {!canCreateParcels(mode)
            ? "معطّل في هذا الوضع"
            : mode === "mock"
              ? "وهمي فقط"
              : pilot.length === 0
                ? "معطّل — لا طلبية تجربة في OZON_LIVE_ORDERS"
                : pilot.includes(ALL_ELIGIBLE_ORDERS)
                  ? "كل طلبية مؤكَّدة تختارها — بضغطتك على زر الإنشاء في صفحتها، مع خطوة تأكيد"
                  : `طلبيات التجربة فقط: ${pilot.join("، ")}`}
        </dd>
      </dl>

      <OzonInspectForm />
    </div>
  );
}
