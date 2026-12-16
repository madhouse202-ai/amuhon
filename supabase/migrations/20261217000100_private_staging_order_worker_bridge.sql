begin;

-- Connect the existing owner-only staging order rows to the already deployed
-- render and notification code without inserting into commercial order tables.
alter table public.amuhon_private_staging_order_flow_tests
  add column pricing_version text,
  add column worker_requested_at timestamptz,
  add column worker_requested_by uuid,
  add column worker_snapshot_sha256 text,
  add column pdf_worker_state text not null default 'not_requested',
  add column pdf_worker_lease_id uuid,
  add column pdf_worker_lease_expires_at timestamptz,
  add column pdf_worker_attempt_count integer not null default 0,
  add column pdf_worker_error_code text,
  add column pdf_worker_body_object_key text,
  add column pdf_worker_cover_object_key text,
  add column pdf_worker_page_count integer,
  add column pdf_worker_body_sha256 text,
  add column pdf_worker_cover_sha256 text,
  add column pdf_worker_body_size_bytes integer,
  add column pdf_worker_cover_size_bytes integer,
  add column pdf_worker_completed_at timestamptz,
  add column notification_capture_state text not null default 'not_requested',
  add column notification_capture_lease_id uuid,
  add column notification_capture_lease_expires_at timestamptz,
  add column notification_capture_attempt_count integer not null default 0,
  add column notification_capture_error_code text,
  add column notification_capture_payload_sha256 text,
  add column notification_captured_at timestamptz;

alter table public.amuhon_private_staging_order_flow_tests
  add constraint private_staging_worker_price_version check (
    pricing_version is null or pricing_version ~ '^[A-Za-z0-9._-]{1,64}$'
  ),
  add constraint private_staging_worker_request_shape check (
    (worker_requested_at is null and worker_requested_by is null and worker_snapshot_sha256 is null and
      pdf_worker_state = 'not_requested' and notification_capture_state = 'not_requested') or
    (worker_requested_at is not null and worker_requested_by is not null and
      pricing_version is not null and worker_snapshot_sha256 is not null and worker_snapshot_sha256 ~ '^[a-f0-9]{64}$' and pdf_worker_state <> 'not_requested' and
      notification_capture_state <> 'not_requested')
  ),
  add constraint private_staging_pdf_worker_state check (
    pdf_worker_state in ('not_requested', 'queued', 'rendering', 'succeeded', 'failed', 'rights_stopped')
  ),
  add constraint private_staging_pdf_worker_attempts check (
    pdf_worker_attempt_count between 0 and 5
  ),
  add constraint private_staging_pdf_worker_error check (
    pdf_worker_error_code is null or pdf_worker_error_code in (
      'aozora_unavailable', 'storage_unavailable', 'processing_timeout', 'worker_unavailable',
      'invalid_snapshot', 'invalid_render', 'page_count_mismatch', 'internal_error', 'rights_ineligible'
    )
  ),
  add constraint private_staging_pdf_worker_state_shape check (
    (pdf_worker_state = 'rendering' and pdf_worker_lease_id is not null and pdf_worker_lease_expires_at is not null
      and pdf_worker_completed_at is null) or
    (pdf_worker_state = 'succeeded' and pdf_worker_lease_id is null and pdf_worker_lease_expires_at is null
      and pdf_worker_completed_at is not null and pdf_worker_body_object_key is not null
      and pdf_worker_cover_object_key is not null and pdf_worker_page_count = body_pdf_page_count
      and pdf_worker_body_sha256 is not null and pdf_worker_body_sha256 ~ '^[a-f0-9]{64}$'
      and pdf_worker_cover_sha256 is not null and pdf_worker_cover_sha256 ~ '^[a-f0-9]{64}$'
      and pdf_worker_body_size_bytes is not null and pdf_worker_body_size_bytes between 1 and 40000000
      and pdf_worker_cover_size_bytes is not null and pdf_worker_cover_size_bytes between 1 and 40000000) or
    (pdf_worker_state = 'failed' and pdf_worker_lease_id is null and pdf_worker_lease_expires_at is null
      and pdf_worker_error_code is not null and pdf_worker_completed_at is null) or
    (pdf_worker_state = 'rights_stopped' and pdf_worker_lease_id is null and pdf_worker_lease_expires_at is null
      and pdf_worker_error_code = 'rights_ineligible' and pdf_worker_completed_at is not null) or
    (pdf_worker_state in ('not_requested', 'queued') and pdf_worker_lease_id is null
      and pdf_worker_lease_expires_at is null and pdf_worker_completed_at is null)
  ),
  add constraint private_staging_notification_capture_state check (
    notification_capture_state in ('not_requested', 'queued', 'sending', 'captured', 'failed')
  ),
  add constraint private_staging_notification_capture_attempts check (
    notification_capture_attempt_count between 0 and 5
  ),
  add constraint private_staging_notification_capture_error check (
    notification_capture_error_code is null or notification_capture_error_code in (
      'template_invalid', 'capture_failed', 'attempt_limit_reached'
    )
  ),
  add constraint private_staging_notification_capture_shape check (
    (notification_capture_state = 'sending' and notification_capture_lease_id is not null and
      notification_capture_lease_expires_at is not null and notification_captured_at is null) or
    (notification_capture_state = 'captured' and notification_capture_lease_id is null and
      notification_capture_lease_expires_at is null and notification_captured_at is not null and
      notification_capture_payload_sha256 is not null and notification_capture_payload_sha256 ~ '^[a-f0-9]{64}$') or
    (notification_capture_state = 'failed' and notification_capture_lease_id is null and
      notification_capture_lease_expires_at is null and notification_capture_error_code is not null and
      notification_captured_at is null) or
    (notification_capture_state in ('not_requested', 'queued') and notification_capture_lease_id is null and
      notification_capture_lease_expires_at is null and notification_captured_at is null)
  );

create index private_staging_order_pdf_worker_claim_idx
  on public.amuhon_private_staging_order_flow_tests (worker_requested_at, order_id)
  where pdf_worker_state in ('queued', 'rendering');

create function public._amuhon_private_staging_worker_snapshot_immutable_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if old.worker_requested_at is not null and row(
    new.order_id, new.idempotency_key, new.status, new.book_title, new.editor_label, new.work_ids,
    new.book_snapshot, new.body_pdf_page_count, new.cover_style, new.cover_color, new.amount_yen,
    new.currency, new.stripe_checkout_session_id, new.stripe_livemode, new.source_manifest,
    new.files_ready_at, new.paid_at, new.assets_ready_at, new.created_at, new.pricing_version,
    new.worker_requested_at, new.worker_requested_by, new.worker_snapshot_sha256
  ) is distinct from row(
    old.order_id, old.idempotency_key, old.status, old.book_title, old.editor_label, old.work_ids,
    old.book_snapshot, old.body_pdf_page_count, old.cover_style, old.cover_color, old.amount_yen,
    old.currency, old.stripe_checkout_session_id, old.stripe_livemode, old.source_manifest,
    old.files_ready_at, old.paid_at, old.assets_ready_at, old.created_at, old.pricing_version,
    old.worker_requested_at, old.worker_requested_by, old.worker_snapshot_sha256
  ) then
    raise exception 'PRIVATE_WORKER_SNAPSHOT_IMMUTABLE';
  end if;
  return new;
end;
$$;
alter function public._amuhon_private_staging_worker_snapshot_immutable_v1() owner to postgres;
revoke all on function public._amuhon_private_staging_worker_snapshot_immutable_v1() from public, anon, authenticated, service_role;
create trigger amuhon_private_staging_worker_snapshot_immutable
before update on public.amuhon_private_staging_order_flow_tests
for each row execute function public._amuhon_private_staging_worker_snapshot_immutable_v1();

create or replace function public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select encode(sha256(convert_to(jsonb_build_object(
    'bookSnapshot', target.book_snapshot,
    'pageCount', target.body_pdf_page_count,
    'coverStyle', target.cover_style,
    'coverColor', target.cover_color,
    'amountYen', target.amount_yen,
    'currency', target.currency,
    'pricingVersion', target.pricing_version,
    'workIds', to_jsonb(target.work_ids)
  )::text, 'UTF8')), 'hex')
  from public.amuhon_private_staging_order_flow_tests as target
  where target.order_id = p_order_id;
$$;
alter function public._amuhon_private_staging_worker_snapshot_sha256_v1(uuid) owner to postgres;
revoke all on function public._amuhon_private_staging_worker_snapshot_sha256_v1(uuid) from public, anon, authenticated, service_role;

create or replace function public._amuhon_private_staging_worker_scope_blocked_v1(p_book_snapshot jsonb)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.get_private_demo_scope_current_decisions() as decision
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(p_book_snapshot -> 'works') = 'array'
        then p_book_snapshot -> 'works' else '[]'::jsonb end
    ) as work(value)
    where decision.decision = 'ng' and (
      (decision.scope_type = 'work' and decision.subject_id = (work.value ->> 'id')) or
      (decision.scope_type = 'author' and exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(work.value -> 'catalogRights' -> 'contributors') = 'array'
            then work.value -> 'catalogRights' -> 'contributors' else '[]'::jsonb end
        ) as contributor(value)
        cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(contributor.value -> 'personIds') = 'array'
            then contributor.value -> 'personIds' else '[]'::jsonb end
        ) as person(id)
        where contributor.value ->> 'role' in ('著者', '作者', '原著者') and person.id = decision.subject_id
      ))
    )
  );
$$;
alter function public._amuhon_private_staging_worker_scope_blocked_v1(jsonb) owner to postgres;
revoke all on function public._amuhon_private_staging_worker_scope_blocked_v1(jsonb) from public, anon, authenticated, service_role;

create or replace function public.request_amuhon_private_staging_worker_v1(p_order_id uuid, p_actor_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
  expected_amount bigint;
  effective_price_version text;
  snapshot_hash text;
begin
  if p_order_id is null or p_actor_id is null then raise exception 'PRIVATE_WORKER_REQUEST_INVALID'; end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found then raise exception 'PRIVATE_WORKER_ORDER_NOT_FOUND'; end if;
  if target.worker_requested_at is not null then
    return jsonb_build_object('state', 'already_requested', 'pdfState', target.pdf_worker_state,
      'notificationState', target.notification_capture_state);
  end if;
  if target.status is distinct from 'assets_ready' or target.paid_at is null or target.stripe_livemode is distinct from false or
     target.stripe_checkout_session_id is null or target.stripe_checkout_session_id !~ '^cs_test_[A-Za-z0-9]+$' or target.amount_yen is null or
     target.source_manifest ->> 'schema' is distinct from 'amuhon-private-staging-order-flow/v1' or
     target.source_manifest ->> 'purpose' is distinct from 'private_staging_test_only' or
     target.source_manifest ->> 'globalRightsPolicyChanged' is distinct from 'false' or
     target.source_manifest ->> 'notifications' is distinct from 'suppressed' or
     target.source_manifest -> 'legalReview' ->> 'status' is distinct from 'unconfirmed' or
     target.source_manifest -> 'legalReview' ->> 'approver' is not null or
     target.source_manifest -> 'ownerDecision' ->> 'scope' is distinct from 'owner_only_until_2026-12-25' or
     target.source_manifest -> 'privateTestScope' ->> 'privateOnly' is distinct from 'true' or
     target.source_manifest -> 'privateTestScope' ->> 'commercialAuthorization' is distinct from 'none' or
     target.source_manifest -> 'priceSnapshot' ->> 'amountYen' is distinct from target.amount_yen::text or
     target.source_manifest -> 'priceSnapshot' ->> 'currency' is distinct from target.currency or
     jsonb_typeof(target.book_snapshot) is distinct from 'object' or
     target.book_snapshot ->> 'title' is distinct from target.book_title or
     target.book_snapshot ->> 'editor' is distinct from target.editor_label or
     target.book_snapshot ->> 'coverStyle' is distinct from target.cover_style or
     target.book_snapshot ->> 'coverColor' is distinct from target.cover_color or
     jsonb_typeof(target.book_snapshot -> 'works') is distinct from 'array' or
     (case when jsonb_typeof(target.book_snapshot -> 'works') = 'array'
       then jsonb_array_length(target.book_snapshot -> 'works') <> cardinality(target.work_ids)
       else true end) or
     exists (
       select 1 from jsonb_array_elements(
         case when jsonb_typeof(target.book_snapshot -> 'works') = 'array'
           then target.book_snapshot -> 'works' else '[]'::jsonb end
       ) with ordinality as item(value, ordinal)
       where item.value ->> 'id' is distinct from target.work_ids[item.ordinal::integer]
         or coalesce(item.value ->> 'sourceSha256', '') !~ '^[a-f0-9]{64}$'
         or jsonb_typeof(item.value -> 'catalogRights') is distinct from 'object'
     ) then
    raise exception 'PRIVATE_WORKER_ORDER_NOT_ELIGIBLE';
  end if;

  effective_price_version := coalesce(target.pricing_version, target.source_manifest -> 'priceSnapshot' ->> 'pricingVersion');
  if effective_price_version is null or
     target.source_manifest -> 'priceSnapshot' ->> 'pricingVersion' is distinct from effective_price_version then
    raise exception 'PRIVATE_WORKER_PRICE_SNAPSHOT_INVALID';
  end if;
  if effective_price_version = '20261213-v1' then
    expected_amount := case
      when target.body_pdf_page_count between 24 and 50 then 1480
      when target.body_pdf_page_count between 51 and 100 then 1980
      when target.body_pdf_page_count between 101 and 150 then 2280
      when target.body_pdf_page_count between 151 and 200 then 2580
      when target.body_pdf_page_count between 201 and 250 then 2880
      when target.body_pdf_page_count between 251 and 300 then 3180
      when target.body_pdf_page_count between 301 and 350 then 3680
      when target.body_pdf_page_count between 351 and 400 then 4180
      when target.body_pdf_page_count between 401 and 450 then 4480
      when target.body_pdf_page_count between 451 and 500 then 4780
      else null end;
  else
    expected_amount := null;
  end if;
  if expected_amount is null or target.amount_yen <> expected_amount or target.currency <> 'jpy' then
    raise exception 'PRIVATE_WORKER_PRICE_SNAPSHOT_INVALID';
  end if;
  if public._amuhon_private_staging_worker_scope_blocked_v1(target.book_snapshot) then
    raise exception 'PRIVATE_WORKER_SCOPE_STOPPED';
  end if;

  -- Older private test orders persist priceSnapshot in their immutable source manifest.
  -- Promote that verified version into the dedicated column before sealing the worker hash.
  update public.amuhon_private_staging_order_flow_tests set pricing_version = effective_price_version
  where order_id = p_order_id
  returning * into target;
  snapshot_hash := public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id);
  if snapshot_hash is null then raise exception 'PRIVATE_WORKER_SNAPSHOT_INVALID'; end if;
  update public.amuhon_private_staging_order_flow_tests set
    worker_requested_at = clock_timestamp(), worker_requested_by = p_actor_id,
    worker_snapshot_sha256 = snapshot_hash,
    pdf_worker_state = 'queued', pdf_worker_error_code = null,
    notification_capture_state = 'queued', notification_capture_error_code = null,
    updated_at = clock_timestamp()
  where order_id = p_order_id;
  return jsonb_build_object('state', 'queued', 'pdfState', 'queued', 'notificationState', 'queued');
end;
$$;
alter function public.request_amuhon_private_staging_worker_v1(uuid, uuid) owner to postgres;
revoke all on function public.request_amuhon_private_staging_worker_v1(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.request_amuhon_private_staging_worker_v1(uuid, uuid) to service_role;

create or replace function public.claim_amuhon_private_staging_order_pdf_render_job_v1(
  p_order_id uuid, p_lease_seconds integer default 900
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
  checked_at timestamptz := clock_timestamp();
  new_lease uuid;
begin
  if p_order_id is null or p_lease_seconds is null or p_lease_seconds not between 60 and 1800 then
    raise exception 'PRIVATE_WORKER_PDF_CLAIM_INVALID';
  end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found or target.worker_requested_at is null or target.worker_snapshot_sha256 is null then return null; end if;
  if target.pdf_worker_state in ('succeeded', 'failed', 'rights_stopped', 'not_requested') then return null; end if;
  if target.pdf_worker_state = 'rendering' and target.pdf_worker_lease_expires_at > checked_at then return null; end if;
  if target.status <> 'assets_ready' or target.paid_at is null or target.stripe_livemode is distinct from false or
     target.stripe_checkout_session_id !~ '^cs_test_[A-Za-z0-9]+$' or
     public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id) <> target.worker_snapshot_sha256 then
    update public.amuhon_private_staging_order_flow_tests set
      pdf_worker_state = 'failed', pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
      pdf_worker_error_code = 'invalid_snapshot', pdf_worker_completed_at = null, updated_at = checked_at
    where order_id = p_order_id;
    return null;
  end if;
  if public._amuhon_private_staging_worker_scope_blocked_v1(target.book_snapshot) then
    update public.amuhon_private_staging_order_flow_tests set
      pdf_worker_state = 'rights_stopped', pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
      pdf_worker_error_code = 'rights_ineligible', pdf_worker_completed_at = checked_at, updated_at = checked_at
    where order_id = p_order_id;
    return null;
  end if;
  if target.pdf_worker_attempt_count >= 5 then
    update public.amuhon_private_staging_order_flow_tests set
      pdf_worker_state = 'failed', pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
      pdf_worker_error_code = 'processing_timeout', pdf_worker_completed_at = null, updated_at = checked_at
    where order_id = p_order_id;
    return null;
  end if;
  new_lease := gen_random_uuid();
  update public.amuhon_private_staging_order_flow_tests set
    pdf_worker_state = 'rendering', pdf_worker_lease_id = new_lease,
    pdf_worker_lease_expires_at = checked_at + make_interval(secs => p_lease_seconds),
    pdf_worker_attempt_count = pdf_worker_attempt_count + 1, pdf_worker_error_code = null,
    updated_at = checked_at
  where order_id = p_order_id;
  return jsonb_build_object(
    'orderId', target.order_id,
    'leaseId', new_lease,
    'leaseExpiresAt', checked_at + make_interval(secs => p_lease_seconds),
    'attemptCount', target.pdf_worker_attempt_count + 1,
    'expectedBodyPdfPageCount', target.body_pdf_page_count,
    'bookSnapshot', target.book_snapshot
  );
end;
$$;
alter function public.claim_amuhon_private_staging_order_pdf_render_job_v1(uuid, integer) owner to postgres;
revoke all on function public.claim_amuhon_private_staging_order_pdf_render_job_v1(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.claim_amuhon_private_staging_order_pdf_render_job_v1(uuid, integer) to service_role;

create or replace function public.fail_amuhon_private_staging_order_pdf_render_job_v1(
  p_order_id uuid, p_lease_id uuid, p_error_code text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
  terminal boolean;
begin
  if p_order_id is null or p_lease_id is null or p_error_code is null or p_error_code not in (
    'aozora_unavailable', 'storage_unavailable', 'processing_timeout', 'worker_unavailable',
    'invalid_snapshot', 'invalid_render', 'page_count_mismatch', 'internal_error', 'rights_ineligible'
  ) then raise exception 'PRIVATE_WORKER_PDF_FAILURE_INVALID'; end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found or target.pdf_worker_state <> 'rendering' or target.pdf_worker_lease_id <> p_lease_id then return false; end if;
  terminal := p_error_code in ('invalid_snapshot', 'invalid_render', 'page_count_mismatch', 'rights_ineligible') or
    target.pdf_worker_attempt_count >= 5;
  update public.amuhon_private_staging_order_flow_tests set
    pdf_worker_state = case when p_error_code = 'rights_ineligible' then 'rights_stopped'
      when terminal then 'failed' else 'queued' end,
    pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
    pdf_worker_error_code = p_error_code,
    pdf_worker_completed_at = case when p_error_code = 'rights_ineligible' then clock_timestamp() else null end,
    updated_at = clock_timestamp()
  where order_id = p_order_id;
  return true;
end;
$$;
alter function public.fail_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text) owner to postgres;
revoke all on function public.fail_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.fail_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text) to service_role;

create or replace function public.complete_amuhon_private_staging_order_pdf_render_job_v1(
  p_order_id uuid, p_lease_id uuid, p_body_object_key text, p_cover_object_key text,
  p_body_pdf_page_count integer, p_body_pdf_sha256 text, p_cover_png_sha256 text,
  p_body_pdf_size_bytes integer, p_cover_png_size_bytes integer
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
  expected_body_key text;
  expected_cover_key text;
begin
  if p_order_id is null or p_lease_id is null then raise exception 'PRIVATE_WORKER_PDF_COMPLETE_INVALID'; end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found then raise exception 'PRIVATE_WORKER_ORDER_NOT_FOUND'; end if;
  expected_body_key := p_order_id::text || '/' || p_lease_id::text || '/body.pdf';
  expected_cover_key := p_order_id::text || '/' || p_lease_id::text || '/cover.png';
  if target.pdf_worker_state = 'succeeded' and target.pdf_worker_body_object_key = expected_body_key and
     target.pdf_worker_cover_object_key = expected_cover_key and target.pdf_worker_body_sha256 = p_body_pdf_sha256 and
     target.pdf_worker_cover_sha256 = p_cover_png_sha256 then
    return jsonb_build_object('state', 'succeeded');
  end if;
  if target.pdf_worker_state = 'rendering' and target.pdf_worker_lease_id = p_lease_id and
     public._amuhon_private_staging_worker_scope_blocked_v1(target.book_snapshot) then
    update public.amuhon_private_staging_order_flow_tests set
      pdf_worker_state = 'rights_stopped', pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
      pdf_worker_error_code = 'rights_ineligible', pdf_worker_completed_at = clock_timestamp(), updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'rights_stopped');
  end if;
  if target.pdf_worker_state <> 'rendering' or target.pdf_worker_lease_id <> p_lease_id or
     target.pdf_worker_lease_expires_at <= clock_timestamp() or target.status <> 'assets_ready' or
     target.paid_at is null or target.stripe_livemode is distinct from false or
     target.stripe_checkout_session_id !~ '^cs_test_[A-Za-z0-9]+$' or
     target.worker_snapshot_sha256 is distinct from public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id) or
     p_body_object_key is distinct from expected_body_key or p_cover_object_key is distinct from expected_cover_key or
     p_body_pdf_page_count is null or p_body_pdf_page_count <> target.body_pdf_page_count or
     p_body_pdf_sha256 is null or p_body_pdf_sha256 !~ '^[a-f0-9]{64}$' or
     p_cover_png_sha256 is null or p_cover_png_sha256 !~ '^[a-f0-9]{64}$' or
     p_body_pdf_size_bytes is null or p_body_pdf_size_bytes not between 1 and 40000000 or
     p_cover_png_size_bytes is null or p_cover_png_size_bytes not between 1 and 40000000 then
    raise exception 'PRIVATE_WORKER_PDF_COMMIT_REFUSED';
  end if;
  update public.amuhon_private_staging_order_flow_tests set
    pdf_worker_state = 'succeeded', pdf_worker_lease_id = null, pdf_worker_lease_expires_at = null,
    pdf_worker_error_code = null, pdf_worker_body_object_key = p_body_object_key,
    pdf_worker_cover_object_key = p_cover_object_key, pdf_worker_page_count = p_body_pdf_page_count,
    pdf_worker_body_sha256 = p_body_pdf_sha256, pdf_worker_cover_sha256 = p_cover_png_sha256,
    pdf_worker_body_size_bytes = p_body_pdf_size_bytes, pdf_worker_cover_size_bytes = p_cover_png_size_bytes,
    pdf_worker_completed_at = clock_timestamp(), updated_at = clock_timestamp()
  where order_id = p_order_id;
  return jsonb_build_object('state', 'succeeded');
end;
$$;
alter function public.complete_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text, text, integer, text, text, integer, integer) owner to postgres;
revoke all on function public.complete_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text, text, integer, text, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.complete_amuhon_private_staging_order_pdf_render_job_v1(uuid, uuid, text, text, integer, text, text, integer, integer) to service_role;

create or replace function public.claim_amuhon_private_staging_notification_capture_v1(
  p_order_id uuid, p_lease_seconds integer default 90
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
  checked_at timestamptz := clock_timestamp();
  new_lease uuid;
begin
  if p_order_id is null or p_lease_seconds is null or p_lease_seconds not between 30 and 300 then
    raise exception 'PRIVATE_NOTIFICATION_CAPTURE_CLAIM_INVALID';
  end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found or target.worker_requested_at is null then return jsonb_build_object('state', 'idle'); end if;
  if target.notification_capture_state in ('captured', 'failed', 'not_requested') then return jsonb_build_object('state', 'idle'); end if;
  if target.notification_capture_state = 'sending' and target.notification_capture_lease_expires_at > checked_at then
    return jsonb_build_object('state', 'idle');
  end if;
  if target.status <> 'assets_ready' or target.paid_at is null or target.stripe_livemode is distinct from false or
     target.stripe_checkout_session_id !~ '^cs_test_[A-Za-z0-9]+$' or
     target.source_manifest ->> 'notifications' <> 'suppressed' or
     target.worker_snapshot_sha256 is distinct from public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id) then
    update public.amuhon_private_staging_order_flow_tests set
      notification_capture_state = 'failed', notification_capture_lease_id = null,
      notification_capture_lease_expires_at = null, notification_capture_error_code = 'template_invalid',
      updated_at = checked_at where order_id = p_order_id;
    return jsonb_build_object('state', 'idle');
  end if;
  if target.notification_capture_attempt_count >= 5 then
    update public.amuhon_private_staging_order_flow_tests set
      notification_capture_state = 'failed', notification_capture_lease_id = null,
      notification_capture_lease_expires_at = null, notification_capture_error_code = 'attempt_limit_reached',
      updated_at = checked_at where order_id = p_order_id;
    return jsonb_build_object('state', 'idle');
  end if;
  new_lease := gen_random_uuid();
  update public.amuhon_private_staging_order_flow_tests set
    notification_capture_state = 'sending', notification_capture_lease_id = new_lease,
    notification_capture_lease_expires_at = checked_at + make_interval(secs => p_lease_seconds),
    notification_capture_attempt_count = notification_capture_attempt_count + 1,
    notification_capture_error_code = null, updated_at = checked_at where order_id = p_order_id;
  return jsonb_build_object(
    'state', 'claimed', 'notificationType', 'operator_paid', 'leaseId', new_lease,
    'orderId', target.order_id,
    'orderNumber', 'AMU-' || to_char(target.created_at, 'YYYYMMDD') || '-' || upper(substr(replace(target.order_id::text, '-', ''), 1, 8)),
    'title', target.book_title, 'pageCount', target.body_pdf_page_count, 'amountYen', target.amount_yen
  );
end;
$$;
alter function public.claim_amuhon_private_staging_notification_capture_v1(uuid, integer) owner to postgres;
revoke all on function public.claim_amuhon_private_staging_notification_capture_v1(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.claim_amuhon_private_staging_notification_capture_v1(uuid, integer) to service_role;

create or replace function public.complete_amuhon_private_staging_notification_capture_v1(
  p_order_id uuid, p_lease_id uuid, p_payload_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
begin
  if p_order_id is null or p_lease_id is null or p_payload_sha256 is null or p_payload_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'PRIVATE_NOTIFICATION_CAPTURE_COMPLETE_INVALID';
  end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found then raise exception 'PRIVATE_WORKER_ORDER_NOT_FOUND'; end if;
  if target.notification_capture_state = 'captured' and target.notification_capture_payload_sha256 = p_payload_sha256 then
    return jsonb_build_object('state', 'captured');
  end if;
  if target.notification_capture_state <> 'sending' or target.notification_capture_lease_id <> p_lease_id or
     target.notification_capture_lease_expires_at <= clock_timestamp() or target.status <> 'assets_ready' or
     target.paid_at is null or target.stripe_livemode is distinct from false or
     target.stripe_checkout_session_id !~ '^cs_test_[A-Za-z0-9]+$' or
     target.source_manifest ->> 'notifications' <> 'suppressed' or
     target.worker_snapshot_sha256 <> public._amuhon_private_staging_worker_snapshot_sha256_v1(p_order_id) then
    raise exception 'PRIVATE_NOTIFICATION_CAPTURE_COMMIT_REFUSED';
  end if;
  update public.amuhon_private_staging_order_flow_tests set
    notification_capture_state = 'captured', notification_capture_lease_id = null,
    notification_capture_lease_expires_at = null, notification_capture_payload_sha256 = p_payload_sha256,
    notification_captured_at = clock_timestamp(), notification_capture_error_code = null,
    updated_at = clock_timestamp() where order_id = p_order_id;
  return jsonb_build_object('state', 'captured');
end;
$$;
alter function public.complete_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) owner to postgres;
revoke all on function public.complete_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.complete_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) to service_role;

create or replace function public.fail_amuhon_private_staging_notification_capture_v1(
  p_order_id uuid, p_lease_id uuid, p_error_code text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target public.amuhon_private_staging_order_flow_tests%rowtype;
begin
  if p_order_id is null or p_lease_id is null or p_error_code is null or
     p_error_code not in ('template_invalid', 'capture_failed') then
    raise exception 'PRIVATE_NOTIFICATION_CAPTURE_FAILURE_INVALID';
  end if;
  select * into target from public.amuhon_private_staging_order_flow_tests where order_id = p_order_id for update;
  if not found or target.notification_capture_state <> 'sending' or target.notification_capture_lease_id <> p_lease_id then
    return jsonb_build_object('state', 'lease_lost');
  end if;
  if target.notification_capture_attempt_count >= 5 then
    update public.amuhon_private_staging_order_flow_tests set
      notification_capture_state = 'failed', notification_capture_lease_id = null,
      notification_capture_lease_expires_at = null, notification_capture_error_code = p_error_code,
      updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'needs_review');
  end if;
  update public.amuhon_private_staging_order_flow_tests set
    notification_capture_state = 'queued',
    notification_capture_lease_id = null, notification_capture_lease_expires_at = null,
    notification_capture_error_code = p_error_code, updated_at = clock_timestamp()
  where order_id = p_order_id;
  return jsonb_build_object('state', 'queued');
end;
$$;
alter function public.fail_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) owner to postgres;
revoke all on function public.fail_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.fail_amuhon_private_staging_notification_capture_v1(uuid, uuid, text) to service_role;

comment on column public.amuhon_private_staging_order_flow_tests.pricing_version is
  'Immutable version identifier for the test order price snapshot. Existing rows remain null until explicitly verified.';
comment on column public.amuhon_private_staging_order_flow_tests.pdf_worker_state is
  'Owner-requested private test render status. This state never enters the commercial render queue.';
comment on column public.amuhon_private_staging_order_flow_tests.notification_capture_state is
  'No-send capture of the existing operator notification template for an owner-requested test order. Never sends email.';

commit;
