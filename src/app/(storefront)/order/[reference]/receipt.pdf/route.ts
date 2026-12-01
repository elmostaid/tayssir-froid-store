import { NextResponse } from "next/server";
import { getOrderByPublicReference, getOrderItemsByPublicReference } from "@/lib/queries/orders";
import { buildCustomerReceiptBodyHtml } from "@/lib/pdf/customerReceiptHtml";
import { renderDocumentPdf } from "@/lib/pdf/pdfResponse";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  const { reference } = await params;

  // نفس الحماية ديال صفحة الطلب: المرجع العمومي (ما كيتخمّنش) هو المفتاح،
  // والوصل ما فيه لا هاتف لا عنوان لا ثمن شراء لا ملاحظات داخلية.
  const order = await getOrderByPublicReference(reference);
  if (!order) {
    return NextResponse.json({ error: "الطلب غير موجود." }, { status: 404 });
  }
  const items = await getOrderItemsByPublicReference(reference);

  return renderDocumentPdf({
    title: `وصل الطلب ${order.publicReference}`,
    filename: `order-${order.publicReference}-receipt.pdf`,
    buildBody: (logoSrc) => buildCustomerReceiptBodyHtml(order, items, { logoSrc }),
    logLabel: `receipt.pdf (${reference})`,
  });
}
