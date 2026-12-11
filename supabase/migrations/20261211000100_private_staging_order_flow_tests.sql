-- Generic owner-only rehearsal ledger for the ordinary order UI.
-- It is deliberately isolated from commercial orders, fulfillment, rights approvals,
-- notification outboxes, and the shared PDF render queue.
create table public.amuhon_private_staging_order_flow_tests (
  order_id uuid primary key,
  idempotency_key uuid not null unique,
  status text not null check (status in ('draft', 'files_ready', 'checkout_created', 'paid', 'assets_ready', 'cancelled', 'failed')),
  book_title text not null check (length(btrim(book_title)) between 1 and 200),
  editor_label text not null check (length(btrim(editor_label)) between 1 and 100),
  work_ids text[] not null check (cardinality(work_ids) between 1 and 10),
  book_snapshot jsonb not null check (jsonb_typeof(book_snapshot) = 'object'),
  body_pdf_page_count integer not null check (body_pdf_page_count between 24 and 500 and body_pdf_page_count % 2 = 0),
  cover_style text not null check (cover_style in ('classic', 'free')),
  cover_color text not null check (cover_color in ('red', 'blue', 'green')),
  amount_yen bigint check (amount_yen is null or amount_yen > 0),
  currency text not null default 'jpy' check (currency = 'jpy'),
  stripe_checkout_session_id text unique check (stripe_checkout_session_id is null or stripe_checkout_session_id ~ '^cs_test_[A-Za-z0-9]+$'),
  stripe_livemode boolean not null default false check (stripe_livemode = false),
  source_manifest jsonb not null check (
    jsonb_typeof(source_manifest) = 'object' and
    source_manifest ->> 'schema' = 'amuhon-private-staging-order-flow/v1' and
    source_manifest ->> 'purpose' = 'private_staging_test_only' and
    source_manifest ->> 'globalRightsPolicyChanged' = 'false' and
    source_manifest -> 'legalReview' ->> 'status' = 'unconfirmed' and
    source_manifest -> 'legalReview' ->> 'approver' is null and
    source_manifest -> 'attorneyConsultation' ->> 'source' = 'user_reported' and
    source_manifest -> 'attorneyConsultation' ->> 'recordedAsFormalLegalApproval' = 'false' and
    source_manifest -> 'ownerDecision' ->> 'source' = 'user_instruction' and
    source_manifest -> 'ownerDecision' ->> 'scope' = 'owner_only_until_2026-12-25' and
    source_manifest ->> 'notifications' = 'suppressed'
  ),
  body_pdf_size_bytes integer check (body_pdf_size_bytes is null or body_pdf_size_bytes between 1 and 40000000),
  cover_png_size_bytes integer check (cover_png_size_bytes is null or cover_png_size_bytes between 1 and 40000000),
  files_ready_at timestamptz,
  paid_at timestamptz,
  assets_ready_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint private_staging_order_flow_paid_timestamp check (status not in ('paid', 'assets_ready') or paid_at is not null),
  constraint private_staging_order_flow_assets_timestamp check (status <> 'assets_ready' or assets_ready_at is not null),
  constraint private_staging_order_flow_files_timestamp check (status not in ('files_ready', 'checkout_created', 'paid', 'assets_ready') or files_ready_at is not null),
  constraint private_staging_order_flow_checkout_session check (status not in ('checkout_created', 'paid', 'assets_ready') or stripe_checkout_session_id is not null)
);

alter table public.amuhon_private_staging_order_flow_tests enable row level security;
revoke all on public.amuhon_private_staging_order_flow_tests from public, anon, authenticated, service_role;
grant select, insert, update on public.amuhon_private_staging_order_flow_tests to service_role;

comment on table public.amuhon_private_staging_order_flow_tests is
  'Owner-only local staging and Stripe test-mode order rehearsal; isolated from commercial orders, rights approvals, fulfillment, notifications, and the shared render queue.';
