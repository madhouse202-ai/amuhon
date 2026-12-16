begin;

-- Preserve the optional editor-written sections when projecting an immutable order snapshot to the render worker.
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
       jsonb_typeof(target_order.book_snapshot -> 'coverColor') is distinct from 'string' or
       (target_order.book_snapshot ? 'editorNotes' and
        jsonb_typeof(target_order.book_snapshot -> 'editorNotes') is distinct from 'object') then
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
      ) || case
        when target_order.book_snapshot ? 'editorNotes'
          then jsonb_build_object('editorNotes', target_order.book_snapshot -> 'editorNotes')
        else '{}'::jsonb
      end
    );
  end loop;
  return null;
end;
$$;
revoke all on function public.claim_amuhon_order_pdf_render_job(integer) from public, anon, authenticated;
grant execute on function public.claim_amuhon_order_pdf_render_job(integer) to service_role;

-- Return the immutable notes snapshot only to the service-role detail RPC. The admin API reduces it to section headings and page counts before responding.
create or replace function public.get_amuhon_admin_order_detail(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_orders%rowtype;
  verified_assets boolean;
  asset_paths_verified boolean;
  works jsonb;
begin
  select * into target from public.amuhon_orders where id = p_order_id;
  if not found then return null; end if;

  asset_paths_verified :=
    (target.body_pdf_storage_path = target.id::text || '/body.pdf' and
     target.cover_png_storage_path = target.id::text || '/cover.png') or
    (target.body_pdf_storage_path ~ ('^' || target.id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/body[.]pdf$') and
     target.cover_png_storage_path = regexp_replace(target.body_pdf_storage_path, '/body[.]pdf$', '/cover.png'));
  verified_assets := target.files_validated_at is not null and
    target.body_pdf_page_count is not null and target.body_pdf_page_count > 0 and
    (target.declared_body_pdf_page_count is null or target.declared_body_pdf_page_count = target.body_pdf_page_count) and
    coalesce(asset_paths_verified, false) and
    target.body_pdf_sha256 ~ '^[a-f0-9]{64}$' and
    target.cover_png_sha256 ~ '^[a-f0-9]{64}$';

  select coalesce(jsonb_agg(
    jsonb_build_object('title', item.work ->> 'title', 'author', item.work ->> 'author')
    order by item.ordinality
  ), '[]'::jsonb)
  into works
  from jsonb_array_elements(
    case when jsonb_typeof(target.book_snapshot -> 'works') = 'array'
      then target.book_snapshot -> 'works' else '[]'::jsonb end
  ) with ordinality as item(work, ordinality);

  return jsonb_build_object(
    'id', target.id,
    'orderNumber', 'AMU-' || to_char(target.created_at, 'YYYYMMDD') || '-' || upper(substr(replace(target.id::text, '-', ''), 1, 8)),
    'title', target.book_snapshot ->> 'title',
    'works', works,
    'pageCount', target.body_pdf_page_count,
    'amountYen', target.amount_minor,
    'currency', target.currency,
    'paymentStatus', target.status,
    'assetsVerified', coalesce(verified_assets, false),
    'canDownloadAssets', target.status = 'paid' and coalesce(verified_assets, false),
    'fulfillmentStatus', target.printer_submission_status,
    'submittedAt', target.printer_submitted_at,
    'customer', jsonb_build_object(
      'name', target.customer ->> 'name',
      'postalCode', target.customer ->> 'postalCode',
      'prefecture', target.customer ->> 'prefecture',
      'city', target.customer ->> 'city',
      'address', target.customer ->> 'address',
      'phone', target.customer ->> 'phone',
      'email', target.customer ->> 'email'
    )
  ) || case
    when target.book_snapshot ? 'editorNotes'
      then jsonb_build_object('editorNotes', target.book_snapshot -> 'editorNotes')
    else '{}'::jsonb
  end;
end;
$$;
revoke all on function public.get_amuhon_admin_order_detail(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_admin_order_detail(uuid) to service_role;

commit;
