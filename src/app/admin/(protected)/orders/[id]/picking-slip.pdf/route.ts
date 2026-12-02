import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/auth/requireAdmin";
import { getAdminOrderById, getAdminOrderItems } from "@/lib/queries/adminOrders";
import { buildPickingSlipBodyHtml, type SlipCopy } from "@/lib/pdf/pickingSlipHtml";
import { renderDocumentPdf } from "@/lib/pdf/pdfResponse";
import { getStoreContact } from "@/lib/pdf/storeContact";

export const runtime = "nodejs";
// أول طلب فدالة باردة كيقلّع Chromium (بضع ثواني)؛ الطلبات الموالية سريعة.
export const maxDuration = 60;

// ?copy=customer ← نسخة نظيفة للزبون (بلا مربعات العلامة ولا المراجعة النهائية).
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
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
  const [items, contact] = await Promise.all([getAdminOrderItems(orderId), getStoreContact()]);
  const copy: SlipCopy = new URL(request.url).searchParams.get("copy") === "customer" ? "customer" : "work";

  return renderDocumentPdf({
    title: `بون الطلبية ${order.orderNumber}`,
    filename: `order-${order.orderNumber}${copy === "customer" ? "-client" : ""}.pdf`,
    buildBody: (iconSrc) => buildPickingSlipBodyHtml(order, items, { iconSrc, contact, copy }),
    pageLabel: order.orderNumber,
    logLabel: `picking-slip.pdf (${orderId})`,
  });
}
