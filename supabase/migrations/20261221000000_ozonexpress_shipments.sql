-- ربط OzonExpress عبر API — المرحلة 2 (Preview بـAPI وهمي).
--
-- إضافة فقط: لا جدول قائم يتغيّر. الطلبية تبقى كما هي، والكرطونات وأرقام
-- تتبعها مربوطة بها هنا. لا شيء في هذه الجداول يمسّ المخزون أو الأرباح أو
-- التسويات (carrier_*): تلك تبقى تُغذّى من فواتير الناقل كما اليوم.
--
-- منع التكرار مكتوب في القاعدة نفسها، لا في الكود وحده:
--   - إرسالية فعّالة واحدة لكل طلبية (فهرس فريد جزئي)؛
--   - كرطونة واحدة لكل رقم ترتيب داخل الإرسالية؛
--   - رقم تتبع فريد عبر كل الإرساليات، حتى الملغاة (رقمنا الخاص فيه رقم
--     الطلبية والجيل ورقم الكرطونة، فلا يُعاد استعماله أبداً).

begin;
set local lock_timeout = '5s';

-- مدن OzonExpress كما تُرجعها https://api.ozonexpress.ma/cities. الأسعار
-- تعريفة أساسية فقط: الفاتورة قد تضيف الوزن الزائد، فالتكلفة النهائية تأتي
-- من الفاتورة لا من هنا.
create table public.ozon_cities (
  id integer primary key,
  ref text check (ref is null or char_length(ref) <= 20),
  name text not null check (char_length(name) between 1 and 160),
  delivered_price numeric(10,2) not null check (delivered_price >= 0),
  refused_price numeric(10,2) not null check (refused_price >= 0),
  returned_price numeric(10,2) not null check (returned_price >= 0),
  active boolean not null default true,
  synced_at timestamptz not null default now()
);

-- «نص هذه المدينة في الطلبيات يعني هذه المدينة عند OzonExpress»: يُحفظ بعد
-- اختيار بشري فقط، ويُقترح في المرة القادمة (ولا يُختار تلقائياً).
create table public.ozon_city_choices (
  city_key text primary key check (char_length(city_key) between 1 and 160),
  ozon_city_id integer not null references public.ozon_cities(id),
  chosen_by text,
  chosen_at timestamptz not null default now(),
  uses integer not null default 1 check (uses >= 1)
);

create table public.ozon_shipments (
  id bigint generated always as identity primary key,
  order_id bigint not null references public.orders(id) on delete restrict,
  -- الجيل يزيد فقط حين يؤكّد المالك أنه حذف الطرود من لوحة OzonExpress
  -- ويريد إعادة الإنشاء (مدينة خاطئة مثلاً). يدخل في رقم التتبع.
  generation integer not null default 1 check (generation between 1 and 50),
  status text not null default 'active' check (status in ('active', 'cancelled')),
  ozon_city_id integer not null references public.ozon_cities(id),
  city_name text not null,
  receiver text not null check (char_length(receiver) between 1 and 200),
  phone text not null check (phone ~ '^0[5-7][0-9]{8}$'),
  address text not null check (char_length(address) between 1 and 500),
  cod_total numeric(12,2) not null check (cod_total >= 0),
  cod_mode text not null check (cod_mode in ('equal', 'manual')),
  parcel_count integer not null check (parcel_count between 1 and 20),
  -- تقدير للعرض فقط (تعريفة المدينة × عدد الكرطونات). لا يُكتب أبداً في
  -- orders.actual_delivery_cost.
  estimated_fee numeric(10,2) check (estimated_fee is null or estimated_fee >= 0),
  delivery_note_ref text check (delivery_note_ref is null or char_length(delivery_note_ref) between 1 and 80),
  dn_parcels_added_at timestamptz,
  dn_saved_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  cancelled_by text,
  cancelled_at timestamptz,
  cancel_reason text,
  constraint ozon_shipments_generation_key unique (order_id, generation),
  constraint ozon_shipments_cancel_pair check ((status = 'cancelled') = (cancelled_at is not null))
);

create unique index ozon_shipments_one_active_per_order
  on public.ozon_shipments (order_id) where status = 'active';

create table public.ozon_parcels (
  id bigint generated always as identity primary key,
  shipment_id bigint not null references public.ozon_shipments(id) on delete restrict,
  seq integer not null check (seq between 1 and 20),
  cod_amount numeric(12,2) not null check (cod_amount >= 0),
  declared_value numeric(12,2) check (declared_value is null or declared_value >= 50),
  tracking_number text not null check (tracking_number ~ '^[A-Z0-9]{6,40}$'),
  -- pending: لم يُرسَل بعد. sending: الطلب خرج ولم يصل جوابه بعد.
  -- created: OzonExpress أكّدت. failed: OzonExpress رفضت صراحةً (لم يُنشأ).
  -- unknown: لا جواب — قد يكون أُنشئ. لا يُعاد إرساله أبداً قبل التحقق بـparcel-info.
  request_state text not null default 'pending'
    check (request_state in ('pending', 'sending', 'created', 'failed', 'unknown')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  sending_at timestamptz,
  confirmed_at timestamptz,
  -- تعريفة OzonExpress كما جاءت في جواب الإنشاء (أساسية، بلا وزن زائد).
  delivered_price numeric(10,2),
  refused_price numeric(10,2),
  returned_price numeric(10,2),
  ozon_status text check (ozon_status is null or ozon_status in
    ('new', 'picked_up', 'in_transit', 'delivered', 'refused', 'returned', 'problem', 'cancelled', 'other')),
  ozon_status_raw text check (ozon_status_raw is null or char_length(ozon_status_raw) <= 120),
  ozon_status_at timestamptz,
  tracked_at timestamptz,
  constraint ozon_parcels_seq_key unique (shipment_id, seq),
  constraint ozon_parcels_confirmed_pair check ((request_state = 'created') = (confirmed_at is not null))
);

create unique index ozon_parcels_tracking_key on public.ozon_parcels (tracking_number);
create index ozon_parcels_open_tracking on public.ozon_parcels (tracked_at)
  where request_state = 'created';

-- سجل كل نداء للـAPI: للتشخيص فقط. بلا مفاتيح، وبلا بيانات زبون.
create table public.ozon_api_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  mode text not null check (mode in ('mock', 'readonly', 'live')),
  action text not null check (char_length(action) <= 40),
  shipment_id bigint references public.ozon_shipments(id) on delete set null,
  parcel_id bigint references public.ozon_parcels(id) on delete set null,
  http_status integer,
  outcome text not null check (outcome in ('ok', 'rejected', 'unknown')),
  duration_ms integer,
  summary text check (summary is null or char_length(summary) <= 500)
);
create index ozon_api_log_at_idx on public.ozon_api_log (at desc);

-- OzonExpress الوهمي (OZON_MODE=mock، ممنوع في الإنتاج بالكود). يحفظ ما
-- «أنشأه» حتى يتصرّف كخادم حقيقي: parcel-info يجد الطرد، والتكرار يُرفض.
create table public.ozon_mock_parcels (
  tracking_number text primary key,
  payload jsonb not null,
  status_step integer not null default 0,
  created_at timestamptz not null default now()
);
create table public.ozon_mock_delivery_notes (
  ref text primary key,
  codes text[] not null default '{}',
  saved boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.ozon_cities enable row level security;
alter table public.ozon_city_choices enable row level security;
alter table public.ozon_shipments enable row level security;
alter table public.ozon_parcels enable row level security;
alter table public.ozon_api_log enable row level security;
alter table public.ozon_mock_parcels enable row level security;
alter table public.ozon_mock_delivery_notes enable row level security;

comment on table public.ozon_shipments is
  'إرسالية OzonExpress لطلبية: كل كرطوناتها مربوطة بالطلبية الأصلية. إنشاء الطرود لا يغيّر حالة الطلبية ولا مخزونها.';
comment on table public.ozon_parcels is
  'كرطونة = طرد OzonExpress برقم تتبع فريد. unknown = لا جواب، لا يُعاد إرساله قبل التحقق.';

commit;
