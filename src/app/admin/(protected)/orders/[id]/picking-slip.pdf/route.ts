import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/auth/requireAdmin";
import { getAdminOrderById, getAdminOrderItems } from "@/lib/queries/adminOrders";
import { buildPickingSlipBodyHtml } from "@/lib/pdf/pickingSlipHtml";
import { renderDocumentPdf } from "@/lib/pdf/pdfResponse";

export const runtime = "nodejs";
// أول طلب فدالة باردة كيقلّع Chromium (بضع ثواني)؛ الطلبات الموالية سريعة.
export const maxDuration = 60;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) {
    return NextResponse.json({ error: "غير مصرَّح." }, { status: 401 });
  }

  const { id } = await params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId)) {
    return NextResponse.json({ error: "معرّف طلب غير صالح." }, { status: 400 });
  }

  // كيتقراو من القاعدة مع كل طلب: أي تعديل فبيانات الزبون ولا ملاحظة البون
  // كيبان فالملف مباشرة.
  const order = await getAdminOrderById(orderId);
  if (!order) {
    return NextResponse.json({ error: "الطلب غير موجود." }, { status: 404 });
  }
  const items = await getAdminOrderItems(orderId);

  return renderDocumentPdf({
    title: `بون تحضير ${order.orderNumber}`,
    filename: `order-${order.orderNumber}-picking.pdf`,
    buildBody: (logoSrc) => buildPickingSlipBodyHtml(order, items, { logoSrc }),
    logLabel: `picking-slip.pdf (${orderId})`,
  });
}
