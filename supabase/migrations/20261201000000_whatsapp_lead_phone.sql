-- طلبات واتساب من السلة: رقم هاتف الزبون كيتسجل قبل فتح واتساب.
--
-- ## لماذا
--
-- السلة كانت كتتسجل بلا حتى وسيلة تواصل («بانتظار بيانات الزبون»). إلا ما
-- صيفطش الزبون الرسالة فواتساب، الطلبية كتضيع: كنعرفو شنو بغا وما كنعرفوش
-- شكون هو (مثال W-25E36126، 30/11/2026). دابا الزر كيطلب الهاتف أولاً.
--
-- ## ما يتغيّر
--
-- عمود واحد فـ`whatsapp_leads`: `customer_phone`، بصيغة محلية موحّدة
-- (0XXXXXXXXX، مغربي 5/6/7). فارغ فكل السلات القديمة (ما كانش كيتسجل أصلاً).
-- لا شيء فـ`orders` ولا المخزون ولا التتبع. الرقم ما كيتصيفطش لـMeta.
--
-- ## التراجع
--
--   alter table public.whatsapp_leads drop column customer_phone;

begin;

alter table public.whatsapp_leads
  add column customer_phone text
    check (customer_phone is null or customer_phone ~ '^0[5-7][0-9]{8}$');

comment on column public.whatsapp_leads.customer_phone is
  'هاتف الزبون كما دخلو قبل فتح واتساب (0XXXXXXXXX). فارغ فالسلات القديمة.';

commit;
