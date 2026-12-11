-- Isolated owner-only rehearsal records. These never enter the commercial
-- order, fulfillment, notification, or rights-approval ledgers.
create table public.amuhon_private_staging_test_orders (
  order_id uuid primary key,
  status text not null check (status in ('checkout_created', 'paid', 'assets_ready', 'cancelled', 'failed')),
  book_title text not null check (length(btrim(book_title)) between 1 and 200),
  work_ids text[] not null check (work_ids = array['16', '4872']::text[]),
  body_pdf_page_count integer not null check (body_pdf_page_count = 28),
  cover_style text not null check (cover_style = 'classic'),
  cover_color text not null check (cover_color = 'red'),
  amount_yen bigint not null check (amount_yen > 0),
  currency text not null check (currency = 'jpy'),
  stripe_checkout_session_id text not null unique check (stripe_checkout_session_id ~ '^cs_test_[A-Za-z0-9]+$'),
  stripe_livemode boolean not null default false check (stripe_livemode = false),
  catalog_fetched_at timestamptz not null,
  source_manifest jsonb not null check (
    jsonb_typeof(source_manifest) = 'object' and
    source_manifest ->> 'schema' = 'amuhon-private-demo-source-manifest/v1' and
    source_manifest ->> 'purpose' = 'private_staging_test_only' and
    source_manifest ->> 'globalRightsPolicyChanged' = 'false' and
    source_manifest -> 'legalReview' ->> 'status' = 'not_recorded' and
    source_manifest -> 'legalReview' ->> 'approver' is null and
    source_manifest -> 'attorneyConsultation' ->> 'source' = 'user_reported' and
    source_manifest -> 'selectedOrder' = '["16", "4872"]'::jsonb and
    jsonb_typeof(source_manifest -> 'sources') = 'array' and
    jsonb_array_length(source_manifest -> 'sources') = 2 and
    source_manifest -> 'sources' -> 0 ->> 'id' = '16' and
    source_manifest -> 'sources' -> 0 ->> 'classification' = 'A' and
    source_manifest -> 'sources' -> 0 ->> 'classificationBasis' = 'official_aozora_copyright_flags' and
    source_manifest -> 'sources' -> 1 ->> 'id' = '4872' and
    source_manifest -> 'sources' -> 1 ->> 'classification' = 'A' and
    source_manifest -> 'sources' -> 1 ->> 'classificationBasis' = 'official_aozora_copyright_flags'
  ),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  paid_at timestamptz,
  assets_ready_at timestamptz,
  constraint private_staging_test_paid_timestamp check (status not in ('paid', 'assets_ready') or paid_at is not null),
  constraint private_staging_test_assets_timestamp check (status <> 'assets_ready' or assets_ready_at is not null)
);

alter table public.amuhon_private_staging_test_orders enable row level security;
revoke all on public.amuhon_private_staging_test_orders from public, anon, authenticated, service_role;
grant select, insert, update on public.amuhon_private_staging_test_orders to service_role;

comment on table public.amuhon_private_staging_test_orders is
  'Owner-only staging rehearsal using Stripe test mode; separate from commercial orders and not evidence of legal approval.';
