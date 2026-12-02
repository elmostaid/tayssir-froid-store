import { NextResponse } from "next/server";
import { getAdminUser } from "@/lib/auth/requireAdmin";
import { getAdminOrderById, getAdminOrderItems } from "@/lib/queries/adminOrders";
import { wrapHtmlDocument } from "@/lib/pdf/htmlFallback";
import { buildPickingSlipBodyHtml, type SlipCopy } from "@/lib/pdf/pickingSlipHtml";
import { getStoreContact } from "@/lib/pdf/storeContact";

// صفحة طباعة مباشرة (وليست بديل PDF فاشل) — نفس محتوى بون الطلبية، مع زر
// "طباعة أو حفظ PDF" بدل تنبيه الفشل، مناسبة لورق A4 (نفس @page في htmlFallback).
// ?copy=customer ← النسخة النظيفة للزبون.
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

  const order = await getAdminOrderById(orderId);
  if (!order) {
    return NextResponse.json({ error: "الطلب غير موجود." }, { status: 404 });
  }
  const [items, contact] = await Promise.all([getAdminOrderItems(orderId), getStoreContact()]);
  const copy: SlipCopy = new URL(request.url).searchParams.get("copy") === "customer" ? "customer" : "work";

  const html = wrapHtmlDocument(
    `بون الطلبية ${order.orderNumber}`,
    buildPickingSlipBodyHtml(order, items, { contact, copy }),
    { mode: "print", pageLabel: order.orderNumber }
  );

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
