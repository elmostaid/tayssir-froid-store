-- الإدارة التجارية — المرحلة الأولى (2026-12-13)
--
-- إضافات فقط: لا يُحذف أي عمود، ولا يُعدَّل أي صف من الطلبيات أو العناوين أو
-- المخزون. الزبون يبقى «مشتقّاً» من الطلبيات (مفتاحه: رقم الهاتف الموحّد
-- 0XXXXXXXXX)، وهذه الجداول تحمل فقط ما لا تحمله الطلبية:
--
--   customer_profiles        نوع الزبون، ملاحظات داخلية، VIP يدوي، «لا تتصل».
--   customer_contacts        سجل التواصل البشري + تأجيل/إغلاق الفرصة.
--   place_aliases            قرار المراجعة اليدوية لكتابة مدينة غامضة أو مجهولة.
--   expense_month_closures   «مصاريف هذا الشهر مكتملة» — بدونها لا يُسمّى الربح صافياً.
--
-- لا يُرسل النظام أي رسالة للزبون: الجداول تسجّل ما فعله إنسان فقط.
-- كل الجداول بلا سياسات RLS ومحجوبة عن anon/authenticated: الوصول من الخادم
-- وحده بعد التحقق من صاحب الحساب، كنمط order_bulk_actions.

-- حماية الطلبيات الواردة أثناء التطبيق: إنشاء customer_contacts (مفتاح أجنبي إلى
-- orders) وتعديل قيد operating_expenses يأخذان قفلاً قصيراً. إن لم يُتَح القفل خلال
-- 5 ثوانٍ يفشل التطبيق كله دون أي أثر (بدل أن تنتظر طلبيات الزبائن خلفه)،
-- ويُعاد لاحقاً. إعداد جلسة فقط — لا يغيّر أي بنية.
set lock_timeout = '5s';

-- 1) ملف الزبون التجاري ------------------------------------------------------
create table if not exists public.customer_profiles (
  phone_key text primary key check (phone_key ~ '^0[5-7][0-9]{8}$'),
  customer_type text not null default 'unknown'
    check (customer_type in ('technician', 'shop', 'wholesaler', 'consumer', 'unknown')),
  -- null = حسب القواعد، true = VIP دائماً، false = ليس VIP أبداً.
  vip_override boolean,
  notes text check (notes is null or char_length(notes) <= 4000),
  do_not_contact boolean not null default false,
  updated_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists customer_profiles_set_updated_at on public.customer_profiles;
create trigger customer_profiles_set_updated_at
  before update on public.customer_profiles
  for each row execute function public.set_updated_at();

alter table public.customer_profiles enable row level security;
revoke all on public.customer_profiles from anon, authenticated;

-- 2) سجل التواصل وحالة الفرصة ------------------------------------------------
--    kind=contact  تواصل فعلي (قناة + نتيجة + متابعة اختيارية)
--    kind=snooze   تأجيل الفرصة حتى next_follow_up_on
--    kind=close    إغلاق الفرصة (تعود تلقائياً بعد طلبية مسلّمة جديدة)
--    kind=reopen   إلغاء إغلاق/تأجيل سابق
create table if not exists public.customer_contacts (
  id bigserial primary key,
  phone_key text not null check (phone_key ~ '^0[5-7][0-9]{8}$'),
  kind text not null check (kind in ('contact', 'snooze', 'close', 'reopen')),
  channel text check (channel is null or channel in ('call', 'whatsapp', 'other')),
  outcome text check (outcome is null or outcome in (
    'ordered', 'interested', 'no_answer', 'not_now', 'wrong_number', 'not_interested', 'other'
  )),
  note text check (note is null or char_length(note) <= 1000),
  next_follow_up_on date,
  related_order_id bigint references public.orders(id) on delete set null,
  created_by text not null,
  created_at timestamptz not null default now(),
  constraint customer_contacts_shape check (
    (kind = 'contact' and channel is not null and outcome is not null)
    or (kind = 'snooze' and next_follow_up_on is not null and channel is null and outcome is null)
    or (kind in ('close', 'reopen') and channel is null and outcome is null)
  )
);

create index if not exists customer_contacts_phone_created_idx
  on public.customer_contacts (phone_key, created_at desc);

alter table public.customer_contacts enable row level security;
revoke all on public.customer_contacts from anon, authenticated;

-- 3) مراجعة المدن يدوياً -------------------------------------------------------
--    raw_key = الكتابة الخام بعد التطبيع (حروف صغيرة، إ/أ/آ→ا، ى→ي، مسافات
--    موحّدة). لا تُعدَّل orders.customer_city أبداً؛ هذا الجدول يقول فقط كيف
--    تُقرأ تلك الكتابة في التحليل.
--    confirmed: الكتابة تعود لـ place_code (رمز مكان من القاموس في الكود).
--    unknown:   رُوجعت ولا يمكن تحديدها — تبقى «غير محدّدة» ولا تعود للطابور.
create table if not exists public.place_aliases (
  raw_key text primary key check (char_length(raw_key) between 1 and 200),
  status text not null check (status in ('confirmed', 'unknown')),
  place_code text check (place_code is null or place_code ~ '^[a-z0-9_.-]{2,80}$'),
  decided_by text not null,
  decided_at timestamptz not null default now(),
  constraint place_aliases_code_when_confirmed check (
    (status = 'confirmed' and place_code is not null) or (status = 'unknown' and place_code is null)
  )
);

alter table public.place_aliases enable row level security;
revoke all on public.place_aliases from anon, authenticated;

-- 4) المصاريف: تصنيفات ناقصة + إقفال الشهر -----------------------------------
alter table public.operating_expenses drop constraint if exists operating_expenses_category_check;
alter table public.operating_expenses add constraint operating_expenses_category_check check (category in (
  'advertising',      -- إشهار
  'rent',             -- كراء
  'fuel_transport',   -- مازوط/نقل
  'wages',            -- أجور وعمال
  'packaging',        -- كرتون وتغليف
  'supplies',         -- لوازم
  'utilities',        -- ماء وكهرباء
  'subscriptions',    -- اشتراكات (هاتف، إنترنت، برامج، استضافة)  — جديد
  'taxes_fees',       -- ضرائب ورسوم إدارية وبنكية                — جديد
  'other'             -- أخرى
));

create table if not exists public.expense_month_closures (
  month date primary key check (extract(day from month) = 1),
  closed_by text not null,
  closed_at timestamptz not null default now(),
  note text check (note is null or char_length(note) <= 500)
);

alter table public.expense_month_closures enable row level security;
revoke all on public.expense_month_closures from anon, authenticated;

-- 5) إعدادات جديدة — بقيم آمنة (الحد الأدنى مُطفأ) --------------------------
--    web_min_order_trial: تجربة حد أدنى لطلبيات الموقع وحدها. مطفأة افتراضياً؛
--    تشغيلها قرار منفصل من صفحة الإعدادات. لا علاقة لها بـ min_order_amount_mad
--    (مسطرة التحليلات القديمة) ولا بالطلبيات اليدوية وطلبيات واتساب.
insert into public.settings (key, value) values
  ('web_min_order_trial', '{"enabled": false, "amountMad": 200, "startedOn": null, "endsOn": null}'::jsonb),
  ('annual_net_profit_goal', '{"year": 2027, "amountMad": 2000000}'::jsonb),
  ('crm_rules', '{}'::jsonb)
on conflict (key) do nothing;

reset lock_timeout;
