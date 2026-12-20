-- تطبيق المندوب: جدول واحد لأربع أنواع سجلات (roster / order / event / settlement).
-- كل صف مربوط بالمكان (restaurant_id) وكل قراءة مفلترة عليه، فمكان مايشوفش بيانات مكان تاني.
-- يُنشأ تلقائيًا على مسار Postgres المباشر (driver-orders-db.js)، والملف ده لمسار Supabase REST.
CREATE TABLE IF NOT EXISTS public.driver_cloud (
  id            text PRIMARY KEY,
  restaurant_id text NOT NULL,
  kind          text NOT NULL,
  ref           text,
  state         text,
  payload       jsonb NOT NULL,
  consumed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS driver_cloud_rid_kind_idx ON public.driver_cloud (restaurant_id, kind, created_at);
CREATE INDEX IF NOT EXISTS driver_cloud_events_idx ON public.driver_cloud (restaurant_id, kind, consumed_at);

-- خاص: ما يتعرضش أبدًا عبر واجهة PostgREST العامة (السيرفر بيستخدم service role).
ALTER TABLE public.driver_cloud ENABLE ROW LEVEL SECURITY;
