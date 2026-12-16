-- إدارة الطلبيات جماعياً + الأرشيف (2026-12-12).
--
-- إضافات فقط: لا يُحذف عمود ولا يُغيَّر معنى عمود موجود.
--
-- 1) الأرشفة إخفاءٌ من القائمة اليومية، لا حذف ولا تغيير حالة. الطلبية
--    المؤرشفة تبقى بكل سطورها وتاريخها وإسنادها، وتبقى داخل كل التقارير
--    (التقارير لا تقرأ هذين العمودين أصلاً).
alter table public.orders
  add column archived_at timestamptz,
  add column archived_by text;

-- لا يُؤرشف إلا الملغى: المؤكدة والمرسلة والمسلّمة والراجعة (المرتبطة
-- بتسويات الناقل) محميّة في القاعدة نفسها، لا في الواجهة وحدها. ونتيجة
-- مقصودة: لا تتغيّر حالة طلبية مؤرشفة قبل إخراجها من الأرشيف.
alter table public.orders add constraint orders_archived_requires_cancelled check (
  archived_at is null or status = 'cancelled'
);

-- القائمة اليومية تقرأ غير المؤرشفة فقط، مرتّبة بالأحدث.
create index if not exists orders_not_archived_created_idx
  on public.orders (created_at desc) where archived_at is null;

-- 2) سبب إلغاء جديد، مع بقاء الأسباب الثمانية كما هي حرفياً.
alter table public.orders drop constraint orders_cancellation_reason_values;
alter table public.orders add constraint orders_cancellation_reason_values check (
  cancellation_reason is null or cancellation_reason = any (array[
    'not_confirmed'::text,
    'unreachable'::text,
    'customer_cancelled'::text,
    'price_rejected'::text,
    'invalid_order'::text,
    'duplicate'::text,
    'out_of_stock'::text,
    'other'::text,
    'wholesale_minimum_not_met'::text -- غير مستوفية لشروط البيع بالجملة
  ])
);

-- 3) سجل العمليات الجماعية. `request_key` فريد: نفس الطلب (ضغطة مزدوجة،
--    إعادة إرسال بعد انقطاع) لا يُنفَّذ مرتين. كل طلبية تُسجَّل أيضاً في
--    order_status_history كالعادة.
create table if not exists public.order_bulk_actions (
  id bigserial primary key,
  request_key uuid not null unique,
  action text not null check (action in ('cancel', 'archive', 'cancel_archive', 'unarchive')),
  cancellation_reason text,
  note text check (note is null or char_length(note) <= 500),
  requested_ids bigint[] not null,
  -- نتيجة كل طلبية: [{orderId, orderNumber, result: done|skipped|failed, ...}]
  -- تُكتب بعد كل طلبية، فيبقى الأثر صحيحاً حتى لو انقطع التنفيذ في الوسط.
  outcomes jsonb not null default '[]'::jsonb,
  actor text not null,
  state text not null default 'running' check (state in ('running', 'done')),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

alter table public.order_bulk_actions enable row level security;
revoke all on public.order_bulk_actions from anon, authenticated;
