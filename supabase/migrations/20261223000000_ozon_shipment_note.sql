-- ملاحظة OzonExpress اختيارية (Commentaire على التيكيت) لكل إرسالية.
--
-- إضافة فقط: عمود واحد قابل للفراغ في جدول ozon_shipments. فارغ = Commentaire
-- فارغ. نفس النص يُرسل لكل كرطونات الطلبية. لا يُكتب فيه رقم الطلبية ولا رقم
-- الكرطونة تلقائياً: الربط الداخلي يبقى عبر ozon_shipments.order_id ورقم التتبع.

begin;
set local lock_timeout = '5s';

alter table public.ozon_shipments
  add column parcel_note text
  check (parcel_note is null or char_length(parcel_note) between 1 and 200);

commit;
