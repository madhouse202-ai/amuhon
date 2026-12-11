-- Separate owner-only test ledger for the explicitly selected 120-page rehearsal.
-- The existing 28-page table and all commercial order paths remain unchanged.
create table public.amuhon_private_staging_test_orders_120 (
  order_id uuid primary key,
  status text not null check (status in ('checkout_created', 'paid', 'assets_ready', 'cancelled', 'failed')),
  book_title text not null check (book_title = 'ぼくのはじめてつくった本'),
  work_ids text[] not null check (work_ids = array['68', '866', '4563']::text[]),
  body_pdf_page_count integer not null check (body_pdf_page_count = 120),
  cover_style text not null check (cover_style = 'classic'),
  cover_color text not null check (cover_color = 'green'),
  amount_yen bigint not null check (amount_yen = 2280),
  currency text not null check (currency = 'jpy'),
  stripe_checkout_session_id text not null unique check (stripe_checkout_session_id ~ '^cs_test_[A-Za-z0-9]+$'),
  stripe_livemode boolean not null default false check (stripe_livemode = false),
  catalog_fetched_at timestamptz not null,
  source_manifest jsonb not null check (
    jsonb_typeof(source_manifest) = 'object' and
    source_manifest ->> 'schema' = 'amuhon-private-demo-source-manifest-120/v1' and
    source_manifest ->> 'purpose' = 'private_staging_test_only' and
    source_manifest ->> 'globalRightsPolicyChanged' = 'false' and
    source_manifest -> 'legalReview' ->> 'status' = 'not_recorded' and
    source_manifest -> 'legalReview' ->> 'approver' is null and
    source_manifest -> 'attorneyConsultation' ->> 'source' = 'user_reported' and
    source_manifest -> 'attorneyConsultation' ->> 'recordedAsFormalLegalApproval' = 'false' and
    source_manifest -> 'selectedOrder' = '["68", "866", "4563"]'::jsonb and
    source_manifest ->> 'bodyPdfPageCount' = '120' and
    source_manifest -> 'cover' ->> 'style' = 'classic' and
    source_manifest -> 'cover' ->> 'color' = 'green' and
    jsonb_typeof(source_manifest -> 'sources') = 'array' and
    jsonb_array_length(source_manifest -> 'sources') = 3 and
    source_manifest -> 'sources' -> 0 ->> 'id' = '68' and
    source_manifest -> 'sources' -> 0 ->> 'classification' = 'A' and
    source_manifest -> 'sources' -> 0 ->> 'classificationBasis' = 'official_aozora_copyright_flags' and
    source_manifest -> 'sources' -> 1 ->> 'id' = '866' and
    source_manifest -> 'sources' -> 1 ->> 'classification' = 'A' and
    source_manifest -> 'sources' -> 1 ->> 'classificationBasis' = 'official_aozora_copyright_flags' and
    source_manifest -> 'sources' -> 2 ->> 'id' = '4563' and
    source_manifest -> 'sources' -> 2 ->> 'classification' = 'A' and
    source_manifest -> 'sources' -> 2 ->> 'classificationBasis' = 'official_aozora_copyright_flags'
  ),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  paid_at timestamptz,
  assets_ready_at timestamptz,
  constraint private_staging_test_120_paid_timestamp check (status not in ('paid', 'assets_ready') or paid_at is not null),
  constraint private_staging_test_120_assets_timestamp check (status <> 'assets_ready' or assets_ready_at is not null)
);

alter table public.amuhon_private_staging_test_orders_120 enable row level security;
revoke all on public.amuhon_private_staging_test_orders_120 from public, anon, authenticated, service_role;
grant select, insert, update on public.amuhon_private_staging_test_orders_120 to service_role;

comment on table public.amuhon_private_staging_test_orders_120 is
  'Separate owner-only staging rehearsal using Stripe test mode; not a commercial order, fulfillment record, or legal approval.';
