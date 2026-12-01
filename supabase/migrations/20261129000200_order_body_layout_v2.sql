-- Additive rollout of the 2-page / 500-page body layout. Existing order snapshots
-- without a version remain pinned to the historical 8-page layout. No prices
-- above the configured 300-page bands are added here.
begin;

-- Layout is pinned to the server-authored order snapshot. Missing version means a
-- historical 8-page order; unknown or malformed versions fail closed.
create or replace function public._amuhon_valid_body_pdf_page_count_v1(
  p_page_count integer,
  p_book_snapshot jsonb
) returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_page_count is null or jsonb_typeof(p_book_snapshot) is distinct from 'object' then false
    when not (p_book_snapshot ? 'productionLayoutVersion') then
      p_page_count between 24 and 496 and p_page_count % 8 = 0
    when jsonb_typeof(p_book_snapshot -> 'productionLayoutVersion') is distinct from 'string' then false
    when p_book_snapshot ->> 'productionLayoutVersion' = 'a6-perfect-binding-8-v1' then
      p_page_count between 24 and 496 and p_page_count % 8 = 0
    when p_book_snapshot ->> 'productionLayoutVersion' = 'a6-perfect-binding-2-v2' then
      p_page_count between 24 and 500 and p_page_count % 2 = 0
    else false
  end;
$$;
revoke all on function public._amuhon_valid_body_pdf_page_count_v1(integer, jsonb)
  from public, anon, authenticated;
grant execute on function public._amuhon_valid_body_pdf_page_count_v1(integer, jsonb)
  to service_role;

create or replace function public.commit_amuhon_order_validation_assets(
  p_order_id uuid,
  p_attempt_id uuid,
  p_lease_id uuid,
  p_body_pdf_page_count integer,
  p_body_pdf_storage_path text,
  p_cover_png_storage_path text,
  p_body_pdf_sha256 text,
  p_cover_png_sha256 text,
  p_body_pdf_size_bytes integer,
  p_cover_png_size_bytes integer
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target_order public.amuhon_orders%rowtype;
  target_attempt public.amuhon_order_temp_upload_attempts%rowtype;
  target_job public.amuhon_order_validation_jobs%rowtype;
  commit_time timestamptz;
  updated_count integer;
begin
  if p_order_id is null or p_attempt_id is null or p_lease_id is null then
    raise exception 'VALIDATION_COMMIT_INPUT_INVALID';
  end if;
  if p_body_pdf_page_count is null or p_body_pdf_page_count < 24 or p_body_pdf_page_count > 500 or p_body_pdf_page_count % 2 <> 0 then
    raise exception 'VALIDATED_PAGE_COUNT_INVALID';
  end if;
  if p_body_pdf_sha256 is null or p_body_pdf_sha256 !~ '^[a-f0-9]{64}$' or
     p_cover_png_sha256 is null or p_cover_png_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'VALIDATED_ASSET_HASH_INVALID';
  end if;
  if p_body_pdf_size_bytes is null or p_body_pdf_size_bytes < 1 or p_body_pdf_size_bytes > 40000000 or
     p_cover_png_size_bytes is null or p_cover_png_size_bytes < 1 or p_cover_png_size_bytes > 40000000 then
    raise exception 'VALIDATED_ASSET_SIZE_INVALID';
  end if;
  if p_body_pdf_storage_path is distinct from (p_order_id::text || '/' || p_attempt_id::text || '/body.pdf') or
     p_cover_png_storage_path is distinct from (p_order_id::text || '/' || p_attempt_id::text || '/cover.png') then
    raise exception 'VALIDATED_ASSET_PATH_INVALID';
  end if;

  -- Lock order -> upload attempt -> validation job. This matches enqueue and
  -- upload registration. Claim/fail/retry lock attempt -> job and never wait on
  -- an order row, so they cannot form the reverse half of a lock cycle.
  select * into target_order
  from public.amuhon_orders
  where id = p_order_id
  for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if not public._amuhon_valid_body_pdf_page_count_v1(p_body_pdf_page_count, target_order.book_snapshot) then
    raise exception 'VALIDATED_PAGE_COUNT_INVALID';
  end if;

  select * into target_attempt
  from public.amuhon_order_temp_upload_attempts
  where id = p_attempt_id
  for update;
  if not found or target_attempt.order_id is distinct from p_order_id then
    raise exception 'ORDER_ATTEMPT_MISMATCH';
  end if;

  select * into target_job
  from public.amuhon_order_validation_jobs
  where attempt_id = p_attempt_id
  for update;
  if not found then raise exception 'VALIDATION_JOB_NOT_FOUND'; end if;

  commit_time := clock_timestamp();

  -- Never rewrite legacy or already-committed order assets, even if a worker
  -- retries with different paths or claims that it has the same files.
  if target_order.files_validated_at is not null or
     target_order.body_pdf_page_count is not null or
     target_order.body_pdf_storage_path is not null or
     target_order.cover_png_storage_path is not null or
     target_order.body_pdf_sha256 is not null or
     target_order.cover_png_sha256 is not null then
    raise exception 'ORDER_FILES_ALREADY_FINALIZED';
  end if;
  if target_order.status <> 'preparing' then raise exception 'ORDER_NOT_PREPARING'; end if;
  if target_order.declared_body_pdf_page_count is not null and
     target_order.declared_body_pdf_page_count is distinct from p_body_pdf_page_count then
    raise exception 'DECLARED_PAGE_COUNT_MISMATCH';
  end if;

  if target_order.upload_lease_id is distinct from target_attempt.lease_id or
     target_order.upload_lease_expires_at is null or target_order.upload_lease_expires_at <= commit_time then
    raise exception 'ORDER_UPLOAD_LEASE_STALE';
  end if;
  if target_attempt.state <> 'issued' or target_attempt.expires_at <= commit_time then
    raise exception 'UPLOAD_ATTEMPT_NOT_ACTIVE';
  end if;
  if target_attempt.body_object_key is distinct from (p_order_id::text || '/' || p_attempt_id::text || '/body.pdf') or
     target_attempt.cover_object_key is distinct from (p_order_id::text || '/' || p_attempt_id::text || '/cover.png') then
    raise exception 'TEMP_ASSET_PATH_INVALID';
  end if;
  if target_job.state <> 'validating' or target_job.lease_id is distinct from p_lease_id or
     target_job.lease_expires_at is null or target_job.lease_expires_at <= commit_time or
     target_attempt.expires_at <= commit_time then
    raise exception 'VALIDATION_LEASE_STALE';
  end if;

  -- Storage I/O and byte verification are deliberately outside PostgreSQL.
  -- The trusted worker must have verified and saved these exact bytes first.
  update public.amuhon_orders set
    body_pdf_page_count = p_body_pdf_page_count,
    body_pdf_storage_path = p_body_pdf_storage_path,
    cover_png_storage_path = p_cover_png_storage_path,
    body_pdf_sha256 = p_body_pdf_sha256,
    cover_png_sha256 = p_cover_png_sha256,
    body_pdf_size_bytes = p_body_pdf_size_bytes,
    cover_png_size_bytes = p_cover_png_size_bytes,
    files_validated_at = commit_time,
    upload_lease_id = null,
    upload_lease_expires_at = null
  where id = p_order_id;

  update public.amuhon_order_validation_jobs set
    state = 'succeeded', lease_id = null, lease_expires_at = null,
    error_code = null, updated_at = commit_time
  where attempt_id = p_attempt_id and state = 'validating' and lease_id = p_lease_id
    and lease_expires_at > commit_time;
  get diagnostics updated_count = row_count;
  if updated_count <> 1 then raise exception 'VALIDATION_LEASE_STALE'; end if;

  return jsonb_build_object(
    'state', 'committed',
    'orderId', p_order_id,
    'attemptId', p_attempt_id,
    'bodyPdfPageCount', p_body_pdf_page_count,
    'filesValidatedAt', commit_time
  );
end;
$$;
revoke all on function public.commit_amuhon_order_validation_assets(uuid, uuid, uuid, integer, text, text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.commit_amuhon_order_validation_assets(uuid, uuid, uuid, integer, text, text, text, text, integer, integer)
  to service_role;

create or replace function public.finish_amuhon_order_asset_upload(
  p_order_id uuid,
  p_upload_token_hash text,
  p_lease_id uuid,
  p_body_pdf_page_count integer,
  p_body_pdf_sha256 text,
  p_cover_png_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
begin
  select * into target from public.amuhon_orders where id = p_order_id for update;
  if not found or target.upload_token_hash is distinct from p_upload_token_hash then
    raise exception 'UPLOAD_NOT_AUTHORIZED';
  end if;
  if target.files_validated_at is not null then
    if target.body_pdf_page_count = p_body_pdf_page_count and
       target.body_pdf_sha256 = p_body_pdf_sha256 and target.cover_png_sha256 = p_cover_png_sha256 then
      return jsonb_build_object('state', 'complete', 'pageCount', target.body_pdf_page_count);
    end if;
    raise exception 'ORDER_FILES_ALREADY_FINALIZED';
  end if;
  if target.status <> 'preparing' or target.upload_lease_id is distinct from p_lease_id or
     target.upload_lease_expires_at <= now() then
    raise exception 'UPLOAD_LEASE_EXPIRED';
  end if;
  if not public._amuhon_valid_body_pdf_page_count_v1(p_body_pdf_page_count, target.book_snapshot) then
    raise exception 'VERIFIED_ASSET_METADATA_INVALID';
  end if;
  if p_body_pdf_page_count < 24 or p_body_pdf_page_count > 500 or p_body_pdf_page_count % 2 <> 0 or
     p_body_pdf_sha256 !~ '^[a-f0-9]{64}$' or p_cover_png_sha256 !~ '^[a-f0-9]{64}$' or
     (target.declared_body_pdf_page_count is not null and
       p_body_pdf_page_count is distinct from target.declared_body_pdf_page_count) then
    raise exception 'VERIFIED_ASSET_METADATA_INVALID';
  end if;

  update public.amuhon_orders set
    body_pdf_page_count = p_body_pdf_page_count,
    body_pdf_storage_path = p_order_id::text || '/body.pdf',
    cover_png_storage_path = p_order_id::text || '/cover.png',
    body_pdf_sha256 = p_body_pdf_sha256,
    cover_png_sha256 = p_cover_png_sha256,
    files_validated_at = now(),
    upload_lease_id = null,
    upload_lease_expires_at = null
  where id = p_order_id;
  return jsonb_build_object('state', 'complete', 'pageCount', p_body_pdf_page_count);
end;
$$;
revoke all on function public.finish_amuhon_order_asset_upload(uuid, text, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.finish_amuhon_order_asset_upload(uuid, text, uuid, integer, text, text) to service_role;

create or replace function public.get_amuhon_order_validation_asset_commit_status(
  p_attempt_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target_order public.amuhon_orders%rowtype;
  target_attempt public.amuhon_order_temp_upload_attempts%rowtype;
  target_job public.amuhon_order_validation_jobs%rowtype;
begin
  if p_attempt_id is null then
    raise exception 'VALIDATION_STATUS_INPUT_INVALID';
  end if;
  select * into target_attempt
  from public.amuhon_order_temp_upload_attempts
  where id = p_attempt_id;
  if not found then raise exception 'ORDER_ATTEMPT_MISMATCH'; end if;
  select * into target_order from public.amuhon_orders where id = target_attempt.order_id;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  select * into target_job from public.amuhon_order_validation_jobs where attempt_id = p_attempt_id;
  if not found then raise exception 'VALIDATION_JOB_NOT_FOUND'; end if;

  if target_job.state = 'succeeded' and target_order.files_validated_at is not null and
     public._amuhon_valid_body_pdf_page_count_v1(target_order.body_pdf_page_count, target_order.book_snapshot) and
     target_order.body_pdf_storage_path = (target_attempt.order_id::text || '/' || p_attempt_id::text || '/body.pdf') and
     target_order.cover_png_storage_path = (target_attempt.order_id::text || '/' || p_attempt_id::text || '/cover.png') and
     target_order.body_pdf_sha256 ~ '^[a-f0-9]{64}$' and target_order.cover_png_sha256 ~ '^[a-f0-9]{64}$' and
     target_order.body_pdf_size_bytes between 1 and 40000000 and
     target_order.cover_png_size_bytes between 1 and 40000000 and
     (target_order.declared_body_pdf_page_count is null or
       target_order.declared_body_pdf_page_count = target_order.body_pdf_page_count) then
    return jsonb_build_object(
      'state', 'committed', 'orderId', target_attempt.order_id, 'attemptId', p_attempt_id,
      'bodyPdfPageCount', target_order.body_pdf_page_count,
      'bodyPdfSha256', target_order.body_pdf_sha256,
      'coverPngSha256', target_order.cover_png_sha256,
      'bodyPdfSizeBytes', target_order.body_pdf_size_bytes,
      'coverPngSizeBytes', target_order.cover_png_size_bytes,
      'filesValidatedAt', target_order.files_validated_at
    );
  end if;

  if target_order.files_validated_at is not null or target_order.body_pdf_page_count is not null or
     target_order.body_pdf_storage_path is not null or target_order.cover_png_storage_path is not null or
     target_order.body_pdf_sha256 is not null or target_order.cover_png_sha256 is not null or
     target_order.body_pdf_size_bytes is not null or target_order.cover_png_size_bytes is not null or
     target_job.state = 'succeeded' then
    return jsonb_build_object('state', 'inconsistent', 'orderId', target_attempt.order_id, 'attemptId', p_attempt_id);
  end if;
  return jsonb_build_object(
    'state', 'not_committed', 'orderId', target_attempt.order_id, 'attemptId', p_attempt_id,
    'jobState', target_job.state
  );
end;
$$;
revoke all on function public.get_amuhon_order_validation_asset_commit_status(uuid)
  from public, anon, authenticated;
grant execute on function public.get_amuhon_order_validation_asset_commit_status(uuid)
  to service_role;

create or replace function public.amuhon_order_temp_upload_attempt_cleanup_eligible(
  p_attempt_id uuid
) returns boolean
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.amuhon_order_temp_upload_attempts as attempts
    left join public.amuhon_order_validation_jobs as jobs on jobs.attempt_id = attempts.id
    left join public.amuhon_orders as orders on orders.id = attempts.order_id
    where attempts.id = p_attempt_id
      and attempts.expires_at <= clock_timestamp()
      and (
        attempts.state in ('issued', 'cleanup_failed') or
        (attempts.state = 'cleaning' and attempts.cleanup_claimed_at <= clock_timestamp() - interval '10 minutes')
      )
      and (
        jobs.attempt_id is null or jobs.state = 'failed' or
        (jobs.state = 'succeeded' and orders.files_validated_at is not null and
         orders.body_pdf_storage_path = (attempts.order_id::text || '/' || attempts.id::text || '/body.pdf') and
         orders.cover_png_storage_path = (attempts.order_id::text || '/' || attempts.id::text || '/cover.png') and
         public._amuhon_valid_body_pdf_page_count_v1(orders.body_pdf_page_count, orders.book_snapshot) and
         (orders.declared_body_pdf_page_count is null or
           orders.declared_body_pdf_page_count = orders.body_pdf_page_count) and
         orders.body_pdf_sha256 ~ '^[a-f0-9]{64}$' and orders.cover_png_sha256 ~ '^[a-f0-9]{64}$' and
         orders.body_pdf_size_bytes between 1 and 40000000 and
         orders.cover_png_size_bytes between 1 and 40000000)
      )
  );
$$;
revoke all on function public.amuhon_order_temp_upload_attempt_cleanup_eligible(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.claim_amuhon_order_pdf_render_job(
  p_lease_seconds integer default 900
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  candidate record;
  target_order public.amuhon_orders%rowtype;
  target_job public.amuhon_order_pdf_render_jobs%rowtype;
  target_work jsonb;
  checked_at timestamptz;
  new_lease_id uuid;
begin
  if p_lease_seconds is null or p_lease_seconds < 60 or p_lease_seconds > 1800 then
    raise exception 'INVALID_PDF_RENDER_LEASE';
  end if;

  for candidate in
    select jobs.order_id
    from public.amuhon_order_pdf_render_jobs as jobs
    join public.amuhon_orders as candidate_order on candidate_order.id = jobs.order_id
    where (jobs.state = 'queued' or
      (jobs.state = 'rendering' and jobs.lease_expires_at <= clock_timestamp()))
      and not public._amuhon_book_works_manual_stop_active_v1(candidate_order.book_snapshot -> 'works')
    order by jobs.created_at, jobs.order_id
    limit 100
  loop
    select * into target_order
    from public.amuhon_orders
    where id = candidate.order_id
    for update skip locked;
    if not found then continue; end if;

    select * into target_job
    from public.amuhon_order_pdf_render_jobs
    where order_id = candidate.order_id
    for update skip locked;
    if not found or not (
      target_job.state = 'queued' or
      (target_job.state = 'rendering' and target_job.lease_expires_at <= clock_timestamp())
    ) then
      continue;
    end if;

    -- Serialize the final manual-stop check with operator stop/resume writes.
    -- Stable ordering prevents deadlocks when a book contains multiple works.
    if jsonb_typeof(target_order.book_snapshot -> 'works') = 'array' then
      for target_work in
        select item.value
        from jsonb_array_elements(target_order.book_snapshot -> 'works') as item(value)
        where jsonb_typeof(item.value) = 'object'
          and coalesce(item.value ->> 'id', '') ~ '^[0-9]{1,12}$'
        order by item.value ->> 'id'
      loop
        perform pg_catalog.pg_advisory_xact_lock(
          pg_catalog.hashtextextended(target_work ->> 'id', 0)
        );
      end loop;
    end if;
    if public._amuhon_book_works_manual_stop_active_v1(target_order.book_snapshot -> 'works') then
      continue;
    end if;

    checked_at := clock_timestamp();
    if target_job.attempt_count >= 5 then
      update public.amuhon_order_pdf_render_jobs set
        state = 'failed', lease_id = null, lease_expires_at = null,
        error_code = 'processing_timeout', updated_at = checked_at
      where order_id = candidate.order_id;
      continue;
    end if;

    if target_order.status <> 'paid' or target_order.files_validated_at is null or
       not public._amuhon_valid_body_pdf_page_count_v1(target_order.body_pdf_page_count, target_order.book_snapshot) or
       nullif(btrim(target_order.body_pdf_storage_path), '') is null or
       nullif(btrim(target_order.cover_png_storage_path), '') is null or
       target_order.body_pdf_sha256 is null or target_order.body_pdf_sha256 !~ '^[a-f0-9]{64}$' or
       target_order.cover_png_sha256 is null or target_order.cover_png_sha256 !~ '^[a-f0-9]{64}$' or
       (target_order.declared_body_pdf_page_count is not null and
        target_order.declared_body_pdf_page_count <> target_order.body_pdf_page_count) or
       jsonb_typeof(target_order.book_snapshot) is distinct from 'object' or
       jsonb_typeof(target_order.book_snapshot -> 'works') is distinct from 'array' or
       (case when jsonb_typeof(target_order.book_snapshot -> 'works') = 'array'
         then jsonb_array_length(target_order.book_snapshot -> 'works') not between 1 and 100
         else true
        end) or
       jsonb_typeof(target_order.book_snapshot -> 'title') is distinct from 'string' or
       nullif(btrim(target_order.book_snapshot ->> 'title'), '') is null or
       jsonb_typeof(target_order.book_snapshot -> 'editor') is distinct from 'string' or
       nullif(btrim(target_order.book_snapshot ->> 'editor'), '') is null or
       jsonb_typeof(target_order.book_snapshot -> 'coverStyle') is distinct from 'string' or
       jsonb_typeof(target_order.book_snapshot -> 'coverColor') is distinct from 'string' then
      update public.amuhon_order_pdf_render_jobs set
        state = 'failed', lease_id = null, lease_expires_at = null,
        error_code = 'invalid_snapshot', updated_at = checked_at
      where order_id = candidate.order_id;
      continue;
    end if;

    if not public._amuhon_book_works_rights_approved_v1(target_order.book_snapshot -> 'works', true) then
      update public.amuhon_order_pdf_render_jobs set
        state = 'failed', lease_id = null, lease_expires_at = null,
        error_code = 'rights_ineligible', updated_at = checked_at
      where order_id = candidate.order_id;
      continue;
    end if;

    new_lease_id := pg_catalog.gen_random_uuid();
    update public.amuhon_order_pdf_render_jobs set
      state = 'rendering', lease_id = new_lease_id,
      lease_expires_at = checked_at + pg_catalog.make_interval(secs => p_lease_seconds),
      attempt_count = attempt_count + 1,
      error_code = null,
      updated_at = checked_at
    where order_id = candidate.order_id
    returning * into target_job;

    return jsonb_build_object(
      'orderId', target_order.id,
      'leaseId', target_job.lease_id,
      'leaseExpiresAt', target_job.lease_expires_at,
      'attemptCount', target_job.attempt_count,
      'expectedBodyPdfPageCount', target_order.body_pdf_page_count,
      'bookSnapshot', jsonb_build_object(
        'title', target_order.book_snapshot ->> 'title',
        'editor', target_order.book_snapshot ->> 'editor',
        'coverStyle', target_order.book_snapshot ->> 'coverStyle',
        'coverColor', target_order.book_snapshot ->> 'coverColor',
        'productionLayoutVersion', coalesce(target_order.book_snapshot ->> 'productionLayoutVersion', 'a6-perfect-binding-8-v1'),
        'works', target_order.book_snapshot -> 'works'
      )
    );
  end loop;
  return null;
end;
$$;
revoke all on function public.claim_amuhon_order_pdf_render_job(integer) from public, anon, authenticated;
grant execute on function public.claim_amuhon_order_pdf_render_job(integer) to service_role;

create or replace function public.complete_amuhon_order_pdf_render_job(
  p_order_id uuid,
  p_lease_id uuid,
  p_body_object_key text,
  p_cover_object_key text,
  p_body_pdf_page_count integer,
  p_body_pdf_sha256 text,
  p_cover_png_sha256 text,
  p_body_pdf_size_bytes integer,
  p_cover_png_size_bytes integer
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target_order public.amuhon_orders%rowtype;
  target_job public.amuhon_order_pdf_render_jobs%rowtype;
  target_work jsonb;
  v_completed_at timestamptz := clock_timestamp();
begin
  if p_order_id is null or p_lease_id is null or
     p_body_object_key is distinct from (p_order_id::text || '/' || p_lease_id::text || '/body.pdf') or
     p_cover_object_key is distinct from (p_order_id::text || '/' || p_lease_id::text || '/cover.png') or
     p_body_pdf_page_count is null or p_body_pdf_page_count < 24 or p_body_pdf_page_count > 500 or p_body_pdf_page_count % 2 <> 0 or
     p_body_pdf_sha256 is null or p_body_pdf_sha256 !~ '^[a-f0-9]{64}$' or
     p_cover_png_sha256 is null or p_cover_png_sha256 !~ '^[a-f0-9]{64}$' or
     p_body_pdf_size_bytes is null or p_body_pdf_size_bytes < 1 or p_body_pdf_size_bytes > 40000000 or
     p_cover_png_size_bytes is null or p_cover_png_size_bytes < 1 or p_cover_png_size_bytes > 40000000 then
    raise exception 'INVALID_PDF_RENDER_OUTPUT';
  end if;

  -- Keep the existing order -> job lock order used by claim/fail and the paid
  -- transition. The service-role worker is the only caller of this function.
  select * into target_order from public.amuhon_orders where id = p_order_id for update;
  if not found then raise exception 'PDF_RENDER_ORDER_NOT_FOUND'; end if;
  if not public._amuhon_valid_body_pdf_page_count_v1(p_body_pdf_page_count, target_order.book_snapshot) then
    raise exception 'INVALID_PDF_RENDER_OUTPUT';
  end if;
  select * into target_job from public.amuhon_order_pdf_render_jobs where order_id = p_order_id for update;
  if not found or target_order.status <> 'paid' or target_job.state <> 'rendering' or
     target_job.lease_id is distinct from p_lease_id or target_job.lease_expires_at <= v_completed_at then
    raise exception 'PDF_RENDER_LEASE_STALE';
  end if;

  -- Scope/policy and the legacy ledger are operator-managed SQL data. These
  -- short SHARE locks serialize their changes with this final decision, so a
  -- concurrent suspension or revocation is seen either before or after this
  -- transaction, never half-way through finalization.
  lock table public.amuhon_aozora_rights_policy_registry in share mode;
  lock table public.amuhon_aozora_rights_scope_batches in share mode;
  lock table public.amuhon_aozora_rights_scope_members in share mode;
  lock table public.amuhon_work_commercial_rights in share mode;
  lock table public.amuhon_work_rights_holders in share mode;

  -- Match the per-work advisory lock used by set_amuhon_work_rights_manual_stop_v1
  -- and by claim. Stable ordering prevents deadlocks for multi-work books.
  if jsonb_typeof(target_order.book_snapshot -> 'works') = 'array' then
    for target_work in
      select item.value
      from jsonb_array_elements(target_order.book_snapshot -> 'works') as item(value)
      where jsonb_typeof(item.value) = 'object'
        and coalesce(item.value ->> 'id', '') ~ '^[0-9]{1,12}$'
      order by item.value ->> 'id'
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(target_work ->> 'id', 0)
      );
    end loop;
  end if;

  -- A manual stop is temporary: release the lease and return the job to the
  -- queue without charging a render attempt. It can run after an operator
  -- records a resume event. The uploaded attempt-specific objects are still
  -- unlinked and the worker will remove them best-effort.
  if public._amuhon_book_works_manual_stop_active_v1(target_order.book_snapshot -> 'works') then
    update public.amuhon_order_pdf_render_jobs set
      state = 'queued', lease_id = null, lease_expires_at = null,
      attempt_count = greatest(attempt_count - 1, 0), error_code = null,
      updated_at = v_completed_at
    where order_id = p_order_id;
    return jsonb_build_object('state', 'rights_stopped');
  end if;

  -- This shared helper validates the current policy registry, latest approved
  -- work scope, order-linked rights snapshot/notice, legacy edition approval,
  -- and manual stop. A permanent mismatch is terminal and never updates the
  -- order's formal asset references.
  if not public._amuhon_book_works_rights_approved_v1(target_order.book_snapshot -> 'works', true) then
    update public.amuhon_order_pdf_render_jobs set
      state = 'failed', lease_id = null, lease_expires_at = null,
      error_code = 'rights_ineligible', updated_at = v_completed_at
    where order_id = p_order_id;
    return jsonb_build_object('state', 'rights_ineligible');
  end if;

  if target_order.files_validated_at is null or target_order.body_pdf_page_count is distinct from p_body_pdf_page_count or
     (target_order.declared_body_pdf_page_count is not null and
      target_order.declared_body_pdf_page_count <> p_body_pdf_page_count) then
    raise exception 'PDF_RENDER_PAGE_COUNT_MISMATCH';
  end if;

  update public.amuhon_orders set
    body_pdf_storage_path = p_body_object_key,
    cover_png_storage_path = p_cover_object_key,
    body_pdf_page_count = p_body_pdf_page_count,
    body_pdf_sha256 = p_body_pdf_sha256,
    cover_png_sha256 = p_cover_png_sha256,
    body_pdf_size_bytes = p_body_pdf_size_bytes,
    cover_png_size_bytes = p_cover_png_size_bytes,
    files_validated_at = v_completed_at
  where id = p_order_id;

  update public.amuhon_order_pdf_render_jobs set
    state = 'succeeded', lease_id = null, lease_expires_at = null,
    error_code = null, completed_at = v_completed_at, updated_at = v_completed_at
  where order_id = p_order_id;
  return jsonb_build_object('state', 'succeeded');
end;
$$;
revoke all on function public.complete_amuhon_order_pdf_render_job(uuid, uuid, text, text, integer, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.complete_amuhon_order_pdf_render_job(uuid, uuid, text, text, integer, text, text, integer, integer) to service_role;

create or replace function public._amuhon_order_print_assets_ready_v1(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  render_state text;
  paths_valid boolean;
begin
  select * into target from public.amuhon_orders where id = p_order_id;
  if not found or target.status <> 'paid' then return false; end if;

  select state into render_state
    from public.amuhon_order_pdf_render_jobs
   where order_id = p_order_id;
  if render_state is distinct from 'succeeded' then return false; end if;

  paths_valid :=
    (target.body_pdf_storage_path = target.id::text || '/body.pdf' and
     target.cover_png_storage_path = target.id::text || '/cover.png') or
    (target.body_pdf_storage_path ~ ('^' || target.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/body[.]pdf$') and
     target.cover_png_storage_path = regexp_replace(target.body_pdf_storage_path, '/body[.]pdf$', '/cover.png'));

  return coalesce(target.files_validated_at is not null and
    public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot) and
    (target.declared_body_pdf_page_count is null or target.declared_body_pdf_page_count = target.body_pdf_page_count) and
    target.body_pdf_sha256 ~ '^[a-f0-9]{64}$' and target.cover_png_sha256 ~ '^[a-f0-9]{64}$' and
    target.body_pdf_size_bytes between 1 and 40000000 and target.cover_png_size_bytes between 1 and 40000000 and
    coalesce(paths_valid, false) and
    public._amuhon_book_works_rights_approved_v1(target.book_snapshot -> 'works', true), false);
exception when others then
  return false;
end;
$$;
revoke all on function public._amuhon_order_print_assets_ready_v1(uuid) from public, anon, authenticated, service_role;

create or replace function public.get_amuhon_admin_order_production_readiness_v1(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  render_state text;
  rights_approved boolean;
  assets_ready boolean;
begin
  select * into target from public.amuhon_orders where id = p_order_id;
  if not found then return null; end if;
  select state into render_state from public.amuhon_order_pdf_render_jobs where order_id = p_order_id;
  rights_approved := public._amuhon_book_works_rights_approved_v1(target.book_snapshot -> 'works', true);
  assets_ready := public._amuhon_order_print_assets_ready_v1(p_order_id);
  return jsonb_build_object(
    'rightsApproved', rights_approved,
    'assetsReady', assets_ready,
    'renderState', coalesce(render_state, case when target.status = 'paid' then 'not_queued' else 'not_applicable' end),
    'pageCount', target.body_pdf_page_count,
    'spineWidthMm', case when public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot)
      then round((0.06 * target.body_pdf_page_count + 0.5)::numeric, 2) else null end,
    'fulfillmentStatus', target.printer_submission_status,
    'printerOrderNumber', target.printer_order_number,
    'submittedAt', target.printer_submitted_at
  );
end;
$$;
revoke all on function public.get_amuhon_admin_order_production_readiness_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_admin_order_production_readiness_v1(uuid) to service_role;

create or replace function public.claim_amuhon_order_paid_notification_v1(
  p_order_id uuid,
  p_lease_seconds integer default 90
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  notification public.amuhon_order_paid_notifications%rowtype;
  target public.amuhon_orders%rowtype;
  expected_amount bigint;
  notification_lease uuid;
  title_value text;
  notifications_enabled boolean;
begin
  if p_order_id is null or p_lease_seconds is null or p_lease_seconds not between 30 and 300 then
    raise exception 'INVALID_ORDER_NOTIFICATION_CLAIM';
  end if;

  select * into notification
  from public.amuhon_order_paid_notifications
  where order_id = p_order_id
  for update;
  if not found then return jsonb_build_object('state', 'missing'); end if;
  if notification.status = 'suppressed' then
    return jsonb_build_object('state', 'suppressed');
  end if;
  select enabled into notifications_enabled from public.amuhon_order_paid_notification_settings where singleton;
  if not coalesce(notifications_enabled, false) then return jsonb_build_object('state', 'disabled'); end if;
  if notification.status = 'sent' then return jsonb_build_object('state', 'sent'); end if;
  if notification.status = 'needs_review' then return jsonb_build_object('state', 'needs_review'); end if;
  if notification.status = 'sending' and notification.lease_expires_at > clock_timestamp() then
    return jsonb_build_object('state', 'busy');
  end if;

  -- Resend retains idempotency keys for 24 hours. Stop automatic retries
  -- before that window expires so an ambiguous send cannot become a duplicate.
  if notification.first_attempt_at is not null and
     notification.first_attempt_at <= clock_timestamp() - interval '23 hours' then
    update public.amuhon_order_paid_notifications set
      status = 'needs_review', lease_id = null, lease_expires_at = null,
      last_error_code = 'retry_window_expired', updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'needs_review');
  end if;
  if notification.attempt_count >= 8 then
    update public.amuhon_order_paid_notifications set
      status = 'needs_review', lease_id = null, lease_expires_at = null,
      last_error_code = 'retry_limit_reached', updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'needs_review');
  end if;
  if notification.status = 'queued' and notification.next_attempt_at > clock_timestamp() then
    return jsonb_build_object('state', 'retry_wait');
  end if;

  select * into target from public.amuhon_orders where id = p_order_id;
  if not found or target.status is distinct from 'paid' then
    update public.amuhon_order_paid_notifications set
      status = 'needs_review', lease_id = null, lease_expires_at = null,
      last_error_code = 'order_not_paid', updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'needs_review');
  end if;

  expected_amount := case
    when target.body_pdf_page_count between 24 and 100 then 1980
    when target.body_pdf_page_count between 101 and 150 then 2280
    when target.body_pdf_page_count between 151 and 200 then 2580
    when target.body_pdf_page_count between 201 and 250 then 2880
    when target.body_pdf_page_count between 251 and 300 then 3180
    else null
  end;
  title_value := target.book_snapshot ->> 'title';
  if target.files_validated_at is null or target.body_pdf_page_count is null or
     not public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot) or expected_amount is null or
     (target.declared_body_pdf_page_count is not null and
      target.declared_body_pdf_page_count is distinct from target.body_pdf_page_count) or
     target.body_pdf_storage_path is null or target.cover_png_storage_path is null or
     target.body_pdf_sha256 is null or target.body_pdf_sha256 !~ '^[a-f0-9]{64}$' or
     target.cover_png_sha256 is null or target.cover_png_sha256 !~ '^[a-f0-9]{64}$' or
     target.amount_minor is distinct from expected_amount or target.currency is distinct from 'JPY' or
     target.shipping_minor is distinct from 0 or target.stripe_payment_id is null or
     target.stripe_payment_id !~ '^pi_[A-Za-z0-9]+$' or
     jsonb_typeof(target.book_snapshot) is distinct from 'object' or
     jsonb_typeof(target.book_snapshot -> 'title') is distinct from 'string' or
     title_value is null or char_length(btrim(title_value)) not between 1 and 200 then
    update public.amuhon_order_paid_notifications set
      status = 'needs_review', lease_id = null, lease_expires_at = null,
      last_error_code = 'notification_job_invalid', updated_at = clock_timestamp()
    where order_id = p_order_id;
    return jsonb_build_object('state', 'needs_review');
  end if;

  notification_lease := pg_catalog.gen_random_uuid();
  update public.amuhon_order_paid_notifications set
    status = 'sending', attempt_count = attempt_count + 1,
    first_attempt_at = coalesce(first_attempt_at, clock_timestamp()),
    lease_id = notification_lease,
    lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
    last_error_code = null, updated_at = clock_timestamp()
  where order_id = p_order_id;

  return jsonb_build_object(
    'state', 'claimed',
    'orderId', target.id,
    'leaseId', notification_lease,
    'orderNumber', 'AMU-' || to_char(target.created_at, 'YYYYMMDD') || '-' ||
      upper(substr(replace(target.id::text, '-', ''), 1, 8)),
    'title', title_value,
    'pageCount', target.body_pdf_page_count,
    'amountYen', target.amount_minor
  );
end;
$$;
revoke all on function public.claim_amuhon_order_paid_notification_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_amuhon_order_paid_notification_v1(uuid, integer) to service_role;

-- Reuse the layout-version helper at the public Checkout boundary as well as
-- during upload validation and PDF processing. Pricing intentionally ends at 300.
create or replace function public.get_amuhon_order_checkout_status(
  p_order_id uuid,
  p_upload_token_hash text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  quoted_amount bigint;
  files_verified boolean;
  price_consistent boolean;
  can_checkout boolean;
  checkout_state text;
begin
  if p_upload_token_hash is null or p_upload_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'ORDER_NOT_AUTHORIZED';
  end if;
  select * into target from public.amuhon_orders where id = p_order_id;
  if not found or target.upload_token_hash is distinct from p_upload_token_hash then
    raise exception 'ORDER_NOT_AUTHORIZED';
  end if;

  quoted_amount := case
    when target.body_pdf_page_count between 24 and 100 then 1980
    when target.body_pdf_page_count between 101 and 150 then 2280
    when target.body_pdf_page_count between 151 and 200 then 2580
    when target.body_pdf_page_count between 201 and 250 then 2880
    when target.body_pdf_page_count between 251 and 300 then 3180
    else null
  end;
  files_verified := target.files_validated_at is not null and
    target.body_pdf_page_count is not null and
    public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot) and
    (target.declared_body_pdf_page_count is null or target.declared_body_pdf_page_count = target.body_pdf_page_count) and
    target.body_pdf_storage_path is not null and target.cover_png_storage_path is not null and
    target.body_pdf_sha256 is not null and target.cover_png_sha256 is not null;
  price_consistent := coalesce(
    (target.amount_minor is null and target.currency is null and target.shipping_minor is null) or
    (target.amount_minor = quoted_amount and target.currency = 'JPY' and target.shipping_minor = 0), false);
  can_checkout := files_verified and quoted_amount is not null and price_consistent and
    target.status in ('preparing', 'ready_for_payment') and
    (target.stripe_checkout_attempt_id is null or target.stripe_checkout_session_id is not null or
     target.stripe_checkout_started_at > now() - interval '30 minutes') and
    (target.stripe_checkout_session_id is null or target.stripe_checkout_expires_at > now());
  checkout_state := case
    when target.status = 'paid' then 'paid'
    when target.stripe_checkout_session_id is not null and target.stripe_checkout_expires_at <= now() then 'expired_review_required'
    when target.stripe_checkout_attempt_id is not null and target.stripe_checkout_session_id is null and
         target.stripe_checkout_started_at <= now() - interval '30 minutes' then 'uncertain_review_required'
    when target.stripe_checkout_session_id is not null then 'session_available'
    when target.stripe_checkout_attempt_id is not null then 'session_creation_pending'
    else 'not_started'
  end;

  return jsonb_build_object(
    'orderId', target.id,
    'status', target.status,
    'pageCount', target.body_pdf_page_count,
    'filesVerified', files_verified,
    'quotedAmountYen', quoted_amount,
    'amountYen', target.amount_minor,
    'currency', coalesce(target.currency, case when quoted_amount is not null then 'JPY' else null end),
    'priceConsistent', price_consistent,
    'canCheckout', coalesce(can_checkout, false),
    'checkoutState', checkout_state,
    'livemode', target.stripe_checkout_livemode
  );
end;
$$;
revoke all on function public.get_amuhon_order_checkout_status(uuid, text) from public, anon, authenticated;
grant execute on function public.get_amuhon_order_checkout_status(uuid, text) to service_role;

create or replace function public.begin_amuhon_order_checkout_v2(
  p_order_id uuid,
  p_upload_token_hash text,
  p_checkout_attempt_id uuid,
  p_livemode boolean
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  quoted_amount bigint;
  attempt_started timestamptz;
begin
  if p_upload_token_hash is null or p_upload_token_hash !~ '^[a-f0-9]{64}$' or
     p_checkout_attempt_id is null or p_livemode is null then
    raise exception 'ORDER_NOT_AUTHORIZED';
  end if;
  select * into target from public.amuhon_orders where id = p_order_id for update;
  if not found or target.upload_token_hash is distinct from p_upload_token_hash then
    raise exception 'ORDER_NOT_AUTHORIZED';
  end if;
  if target.stripe_checkout_livemode is not null and target.stripe_checkout_livemode is distinct from p_livemode then
    raise exception 'STRIPE_MODE_MISMATCH';
  end if;
  if target.status = 'paid' then
    return jsonb_build_object('state', 'paid', 'orderId', target.id, 'livemode', target.stripe_checkout_livemode);
  end if;
  if target.status not in ('preparing', 'ready_for_payment') or target.files_validated_at is null or
     target.body_pdf_page_count is null or
     not public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot) or
     target.body_pdf_storage_path is null or target.cover_png_storage_path is null or
     target.body_pdf_sha256 is null or target.cover_png_sha256 is null or
     (target.declared_body_pdf_page_count is not null and target.declared_body_pdf_page_count <> target.body_pdf_page_count) then
    raise exception 'ORDER_ASSETS_NOT_VERIFIED';
  end if;

  quoted_amount := case
    when target.body_pdf_page_count between 24 and 100 then 1980
    when target.body_pdf_page_count between 101 and 150 then 2280
    when target.body_pdf_page_count between 151 and 200 then 2580
    when target.body_pdf_page_count between 201 and 250 then 2880
    when target.body_pdf_page_count between 251 and 300 then 3180
    else null
  end;
  if quoted_amount is null then raise exception 'ORDER_PAGE_COUNT_UNSUPPORTED'; end if;
  if target.amount_minor is not null and target.amount_minor <> quoted_amount then raise exception 'ORDER_PRICE_MISMATCH'; end if;
  if target.currency is not null and target.currency <> 'JPY' then raise exception 'ORDER_PRICE_MISMATCH'; end if;
  if target.shipping_minor is not null and target.shipping_minor <> 0 then raise exception 'ORDER_PRICE_MISMATCH'; end if;

  if target.status = 'preparing' then
    update public.amuhon_orders set status = 'ready_for_payment', amount_minor = quoted_amount,
      shipping_minor = 0, currency = 'JPY'
    where id = p_order_id;
    select * into target from public.amuhon_orders where id = p_order_id for update;
  end if;
  if target.amount_minor is distinct from quoted_amount or target.currency is distinct from 'JPY' or target.shipping_minor is distinct from 0 then
    raise exception 'ORDER_PRICE_MISMATCH';
  end if;

  if target.stripe_checkout_attempt_id is null then
    attempt_started := now();
    update public.amuhon_orders set stripe_checkout_attempt_id = p_checkout_attempt_id,
      stripe_checkout_started_at = attempt_started, stripe_checkout_livemode = p_livemode
    where id = p_order_id;
    return jsonb_build_object('state', 'create_session', 'orderId', p_order_id,
      'attemptId', p_checkout_attempt_id, 'pageCount', target.body_pdf_page_count,
      'amountYen', quoted_amount, 'currency', 'JPY', 'attemptStartedAt', attempt_started,
      'livemode', p_livemode);
  end if;

  if target.stripe_checkout_livemode is distinct from p_livemode then raise exception 'STRIPE_MODE_MISMATCH'; end if;
  if target.stripe_checkout_session_id is not null then
    if target.stripe_checkout_expires_at <= now() then raise exception 'CHECKOUT_SESSION_EXPIRED_REVIEW_REQUIRED'; end if;
    if target.stripe_checkout_url is null then raise exception 'CHECKOUT_SESSION_REVIEW_REQUIRED'; end if;
    return jsonb_build_object('state', 'session_available', 'orderId', p_order_id,
      'attemptId', target.stripe_checkout_attempt_id, 'pageCount', target.body_pdf_page_count,
      'amountYen', quoted_amount, 'currency', 'JPY', 'sessionId', target.stripe_checkout_session_id,
      'checkoutUrl', target.stripe_checkout_url, 'livemode', target.stripe_checkout_livemode);
  end if;
  if target.stripe_checkout_started_at <= now() - interval '30 minutes' then
    raise exception 'CHECKOUT_SESSION_UNCERTAIN_REVIEW_REQUIRED';
  end if;
  return jsonb_build_object('state', 'create_session', 'orderId', p_order_id,
    'attemptId', target.stripe_checkout_attempt_id, 'pageCount', target.body_pdf_page_count,
    'amountYen', quoted_amount, 'currency', 'JPY', 'attemptStartedAt', target.stripe_checkout_started_at,
    'livemode', target.stripe_checkout_livemode);
end;
$$;
revoke all on function public.begin_amuhon_order_checkout_v2(uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.begin_amuhon_order_checkout_v2(uuid, text, uuid, boolean) to service_role;

create or replace function public.record_amuhon_order_checkout_session_v2(
  p_order_id uuid,
  p_upload_token_hash text,
  p_checkout_attempt_id uuid,
  p_session_id text,
  p_session_url text,
  p_expires_at_epoch bigint,
  p_livemode boolean
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  session_expiry timestamptz;
  expected_amount bigint;
  session_host text;
begin
  if p_upload_token_hash is null or p_upload_token_hash !~ '^[a-f0-9]{64}$' or p_livemode is null or
     p_session_id is null or
     (p_livemode = false and p_session_id !~ '^cs_test_[A-Za-z0-9]+$') or
     (p_livemode = true and p_session_id !~ '^cs_live_[A-Za-z0-9]+$') or
     p_session_url is null or length(p_session_url) > 4096 or
     p_session_url !~* '^https://[a-z0-9.-]+(:443)?/[^[:space:]]*$' or
     position(chr(92) in p_session_url) > 0 or
     p_expires_at_epoch is null then
    raise exception 'INVALID_CHECKOUT_SESSION';
  end if;
  session_host := lower((regexp_match(p_session_url, '^https://([A-Za-z0-9.-]+)', 'i'))[1]);
  if session_host is null or not exists (
    select 1 from public.amuhon_stripe_checkout_allowed_hosts
    where hostname = session_host and enabled is true
  ) then
    raise exception 'INVALID_CHECKOUT_SESSION';
  end if;

  session_expiry := to_timestamp(p_expires_at_epoch);
  if session_expiry <= now() or session_expiry > now() + interval '65 minutes' then raise exception 'INVALID_CHECKOUT_EXPIRY'; end if;
  select * into target from public.amuhon_orders where id = p_order_id for update;
  if not found or target.upload_token_hash is distinct from p_upload_token_hash then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
  if target.stripe_checkout_livemode is distinct from p_livemode then raise exception 'STRIPE_MODE_MISMATCH'; end if;
  if target.body_pdf_page_count is null or target.files_validated_at is null or
     not public._amuhon_valid_body_pdf_page_count_v1(target.body_pdf_page_count, target.book_snapshot) or
     target.stripe_checkout_attempt_id is distinct from p_checkout_attempt_id or
     target.amount_minor is null or target.currency is distinct from 'JPY' or target.shipping_minor is distinct from 0 then
    raise exception 'ORDER_NOT_READY_FOR_PAYMENT';
  end if;
  expected_amount := case
    when target.body_pdf_page_count between 24 and 100 then 1980
    when target.body_pdf_page_count between 101 and 150 then 2280
    when target.body_pdf_page_count between 151 and 200 then 2580
    when target.body_pdf_page_count between 201 and 250 then 2880
    when target.body_pdf_page_count between 251 and 300 then 3180
    else null
  end;
  if expected_amount is null or target.amount_minor is distinct from expected_amount then raise exception 'ORDER_PRICE_MISMATCH'; end if;
  if session_expiry < target.stripe_checkout_started_at - interval '1 minute' or
     session_expiry > target.stripe_checkout_started_at + interval '65 minutes' then raise exception 'INVALID_CHECKOUT_EXPIRY'; end if;
  if target.stripe_checkout_attempt_id is distinct from p_checkout_attempt_id or
     (target.stripe_checkout_session_id is not null and target.stripe_checkout_session_id is distinct from p_session_id) then
    raise exception 'CHECKOUT_ATTEMPT_MISMATCH';
  end if;
  if target.stripe_checkout_session_id = p_session_id and
     (target.stripe_checkout_expires_at is distinct from session_expiry or
      (target.stripe_checkout_url is not null and target.stripe_checkout_url is distinct from p_session_url)) then
    raise exception 'CHECKOUT_SESSION_RESPONSE_MISMATCH';
  end if;
  if target.status not in ('ready_for_payment', 'paid') then raise exception 'ORDER_NOT_READY_FOR_PAYMENT'; end if;
  if target.status = 'paid' and target.stripe_checkout_session_id is distinct from p_session_id then raise exception 'CHECKOUT_SESSION_MISMATCH'; end if;
  update public.amuhon_orders set stripe_checkout_session_id = p_session_id,
    stripe_checkout_url = coalesce(stripe_checkout_url, p_session_url), stripe_checkout_expires_at = session_expiry
  where id = p_order_id;
  return jsonb_build_object('state', case when target.status = 'paid' then 'paid' else 'recorded' end,
    'sessionId', p_session_id, 'checkoutUrl', p_session_url, 'expiresAt', session_expiry,
    'livemode', p_livemode);
end;
$$;
revoke all on function public.record_amuhon_order_checkout_session_v2(uuid, text, uuid, text, text, bigint, boolean) from public, anon, authenticated;
grant execute on function public.record_amuhon_order_checkout_session_v2(uuid, text, uuid, text, text, bigint, boolean) to service_role;

notify pgrst, 'reload schema';
commit;
