begin;

-- Synthetic-only Stripe rehearsal. This ledger is deliberately separate from
-- commercial orders, rights decisions, notification outboxes, and fulfillment.
create table public.amuhon_private_synthetic_order_flow_tests (
  order_id uuid primary key,
  idempotency_key uuid not null unique,
  status text not null check (status in ('files_ready', 'checkout_created', 'paid', 'cancelled')),
  fixture_version text not null check (fixture_version = 'synthetic-work-set-v1'),
  book_title text not null check (length(btrim(book_title)) between 1 and 120),
  editor_label text not null check (length(btrim(editor_label)) between 1 and 80),
  work_ids text[] not null check (cardinality(work_ids) between 1 and 5),
  work_snapshot jsonb not null check (jsonb_typeof(work_snapshot) = 'array'),
  body_pdf_page_count integer not null check (body_pdf_page_count between 24 and 500 and body_pdf_page_count % 2 = 0),
  cover_color text not null check (cover_color in ('red', 'blue', 'green')),
  pricing_version text not null check (pricing_version = '20261213-v1'),
  amount_yen bigint not null check (
    amount_yen = case
      when body_pdf_page_count between 24 and 50 then 1480
      when body_pdf_page_count between 51 and 100 then 1980
      when body_pdf_page_count between 101 and 150 then 2280
      when body_pdf_page_count between 151 and 200 then 2580
      when body_pdf_page_count between 201 and 250 then 2880
      when body_pdf_page_count between 251 and 300 then 3180
      when body_pdf_page_count between 301 and 350 then 3680
      when body_pdf_page_count between 351 and 400 then 4180
      when body_pdf_page_count between 401 and 450 then 4480
      when body_pdf_page_count between 451 and 500 then 4780
      else null
    end
  ),
  currency text not null default 'jpy' check (currency = 'jpy'),
  stripe_checkout_session_id text unique check (
    stripe_checkout_session_id is null or stripe_checkout_session_id ~ '^cs_test_[A-Za-z0-9]+$'
  ),
  stripe_payment_intent_id text check (
    stripe_payment_intent_id is null or stripe_payment_intent_id ~ '^pi_[A-Za-z0-9]+$'
  ),
  stripe_event_id text unique check (stripe_event_id is null or stripe_event_id ~ '^evt_[A-Za-z0-9]+$'),
  notification_capture_state text not null default 'pending'
    check (notification_capture_state in ('pending', 'captured')),
  files_ready_at timestamptz not null,
  checkout_created_at timestamptz,
  paid_at timestamptz,
  notification_captured_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint private_synthetic_checkout_state check (
    (status in ('files_ready', 'cancelled') and stripe_checkout_session_id is null and checkout_created_at is null) or
    (status in ('checkout_created', 'paid') and stripe_checkout_session_id is not null and checkout_created_at is not null)
  ),
  constraint private_synthetic_paid_state check (
    (status = 'paid' and stripe_event_id is not null and paid_at is not null and stripe_payment_intent_id is not null) or
    (status <> 'paid' and stripe_event_id is null and paid_at is null and stripe_payment_intent_id is null)
  ),
  constraint private_synthetic_notification_state check (
    (notification_capture_state = 'pending' and notification_captured_at is null) or
    (notification_capture_state = 'captured' and status = 'paid' and notification_captured_at is not null)
  )
);

alter table public.amuhon_private_synthetic_order_flow_tests enable row level security;
revoke all on public.amuhon_private_synthetic_order_flow_tests from public, anon, authenticated, service_role;
grant select, insert, update on public.amuhon_private_synthetic_order_flow_tests to service_role;

create function public.apply_amuhon_private_synthetic_order_test_payment_v1(
  p_order_id uuid,
  p_session_id text,
  p_event_id text,
  p_payment_intent_id text,
  p_amount_yen bigint,
  p_livemode boolean
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  target public.amuhon_private_synthetic_order_flow_tests%rowtype;
begin
  if p_order_id is null or p_session_id is null or p_session_id !~ '^cs_test_[A-Za-z0-9]+$' or
     p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]+$' or
     p_payment_intent_id is null or p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$' or
     p_amount_yen is null or p_livemode is distinct from false then
    raise exception 'PRIVATE_SYNTHETIC_PAYMENT_INVALID';
  end if;

  select * into target
  from public.amuhon_private_synthetic_order_flow_tests
  where order_id = p_order_id
  for update;
  if not found or target.stripe_checkout_session_id is distinct from p_session_id or
     target.amount_yen is distinct from p_amount_yen then
    raise exception 'PRIVATE_SYNTHETIC_PAYMENT_MISMATCH';
  end if;

  if target.status = 'paid' then
    if target.stripe_event_id = p_event_id and target.stripe_payment_intent_id = p_payment_intent_id then
      return jsonb_build_object('state', 'already_paid');
    end if;
    raise exception 'PRIVATE_SYNTHETIC_PAYMENT_ALREADY_COMMITTED';
  end if;
  if target.status <> 'checkout_created' then raise exception 'PRIVATE_SYNTHETIC_ORDER_NOT_PAYABLE'; end if;

  update public.amuhon_private_synthetic_order_flow_tests
  set status = 'paid', stripe_event_id = p_event_id, stripe_payment_intent_id = p_payment_intent_id,
      paid_at = clock_timestamp(), updated_at = clock_timestamp()
  where order_id = p_order_id;
  return jsonb_build_object('state', 'paid');
end;
$$;

revoke all on function public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid, text, text, text, bigint, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid, text, text, text, bigint, boolean)
  to service_role;

create function public.mark_private_synthetic_notice_capture_v1(
  p_order_id uuid,
  p_event_id text
) returns boolean
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  changed integer;
begin
  if p_order_id is null or p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]+$' then
    raise exception 'PRIVATE_SYNTHETIC_NOTIFICATION_MARK_INVALID';
  end if;
  update public.amuhon_private_synthetic_order_flow_tests
  set notification_capture_state = 'captured', notification_captured_at = coalesce(notification_captured_at, clock_timestamp()),
      updated_at = clock_timestamp()
  where order_id = p_order_id and status = 'paid' and stripe_event_id = p_event_id
    and notification_capture_state = 'pending';
  get diagnostics changed = row_count;
  if changed = 1 then return true; end if;
  return exists (
    select 1 from public.amuhon_private_synthetic_order_flow_tests
    where order_id = p_order_id and status = 'paid' and stripe_event_id = p_event_id
      and notification_capture_state = 'captured'
  );
end;
$$;

revoke all on function public.mark_private_synthetic_notice_capture_v1(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.mark_private_synthetic_notice_capture_v1(uuid, text)
  to service_role;

comment on table public.amuhon_private_synthetic_order_flow_tests is
  'Synthetic-only local staging rehearsal ledger. Separate from commercial orders, rights decisions, notification outboxes, and fulfillment; never used for live payments.';

commit;
