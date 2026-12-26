begin;
-- The order is the immutable edition. A lease owns a distinct pair of object keys.
create table public.amuhon_preprint_jobs (
 order_id uuid primary key references public.amuhon_orders(id) on delete restrict,
 sources jsonb not null check(jsonb_typeof(sources)='array' and octet_length(sources::text)<=4194304),
 request_digest text not null check(request_digest ~ '^[0-9a-f]{64}$'),
 edition jsonb not null, renderer text not null default 'a6-v2-noto-2.003-r1',
 state text not null default 'queued' check(state in ('queued','rendering','failed','ready')),
 lease uuid, until_at timestamptz, attempts int not null default 0,
 reason text, created_at timestamptz not null default now(),
 body_hash text, cover_hash text, committed_lease uuid,
 check((state='rendering')=(lease is not null and until_at is not null)),
 check(state<>'ready' or (body_hash is not null and cover_hash is not null and committed_lease is not null))
);
alter table public.amuhon_preprint_jobs enable row level security;
revoke all on public.amuhon_preprint_jobs from public,anon,authenticated,service_role;

create function public.prepare_amuhon_preprint(p_order_id uuid,p_idempotency_key uuid,p_customer jsonb,p_book_snapshot jsonb,
 p_declared_body_pdf_page_count integer,p_rate_limit_key_hash text,p_upload_token_hash text,p_draft_retention_days integer,p_sources jsonb,p_request_digest text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 -- Same key and secret proof replay the same immutable edition, even after a lost response.
 perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
 select jsonb_build_object('id',o.id,'status',o.status,'createdAt',o.created_at,'created',false,
   'uploadTokenAccepted',o.upload_token_hash=p_upload_token_hash)
 into r from public.amuhon_orders o join public.amuhon_preprint_jobs j on j.order_id=o.id
 where o.idempotency_key=p_idempotency_key and j.request_digest=p_request_digest
 and o.upload_token_hash=p_upload_token_hash and o.status in ('draft','preparing','ready_for_payment')
 and o.draft_expires_at>now();
 if found then return r; end if;
 if exists(select from public.amuhon_orders where idempotency_key=p_idempotency_key)
 then raise exception 'IDEMPOTENCY_KEY_REUSE_MISMATCH'; end if;
 if p_customer is distinct from '{}'::jsonb or jsonb_array_length(p_sources) is distinct from jsonb_array_length(p_book_snapshot->'works')
 or jsonb_array_length(p_sources) not between 1 and 100 or exists(
   select from jsonb_array_elements(p_sources) with ordinality src(data,pos)
   where data->>'sha256' is distinct from p_book_snapshot->'works'->(pos::int-1)->>'sourceSha256'
   or coalesce(data->>'gzip','')='' or data->>'encoding' not in ('utf-8','shift_jis')
 ) then raise exception 'SOURCE_INVALID'; end if;
 if public._amuhon_valid_body_pdf_page_count_v1(p_declared_body_pdf_page_count,p_book_snapshot) is not true
 or public._amuhon_book_works_rights_approved_v1(p_book_snapshot->'works',true) is not true then raise exception 'EDITION_INVALID'; end if;
 r:=public.create_amuhon_order_draft_with_upload_token(p_order_id,p_idempotency_key,p_customer,p_book_snapshot,
 p_declared_body_pdf_page_count,p_rate_limit_key_hash,p_upload_token_hash,p_draft_retention_days);
 if (r->>'created')::boolean then
   insert into public.amuhon_preprint_jobs(order_id,edition,sources,request_digest) values(p_order_id,p_book_snapshot,p_sources,p_request_digest);
 elsif not exists(select from public.amuhon_preprint_jobs where order_id=(r->>'id')::uuid and edition=p_book_snapshot)
 then raise exception 'EDITION_CONFLICT'; end if;
 return r;
end $$;

create function public.claim_amuhon_preprint(p_lease_seconds int,p_limit int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.amuhon_preprint_jobs; o public.amuhon_orders;
begin
 if p_lease_seconds is null or p_lease_seconds not between 60 and 1800 or p_limit is null or p_limit not between 1 and 10 then raise exception 'BAD_LIMIT'; end if;
 perform pg_advisory_xact_lock(hashtextextended('amuhon_preprint',0));
 if (select count(*) from public.amuhon_preprint_jobs where state='rendering' and until_at>now())>=p_limit then return null; end if;
 select q.* into j from public.amuhon_preprint_jobs q join public.amuhon_orders a on a.id=q.order_id
 where (q.state='queued' or (q.state='rendering' and q.until_at<=now()))
 and a.status='draft' and a.files_validated_at is null and a.draft_expires_at>now()
 order by q.created_at limit 1 for update of q,a skip locked;
 if not found then return null; end if;
 select * into strict o from public.amuhon_orders where id=j.order_id;
 if j.attempts>=3 or j.edition is distinct from o.book_snapshot or
 public._amuhon_book_works_rights_approved_v1(j.edition->'works',true) is not true then
 update public.amuhon_preprint_jobs set state='failed',reason='edition_or_retry_limit',lease=null,until_at=null where order_id=j.order_id;
 return null; end if;
 update public.amuhon_preprint_jobs set lease=gen_random_uuid(),until_at=now()+make_interval(secs=>p_lease_seconds),
 state='rendering',attempts=attempts+1,reason=null where order_id=j.order_id returning * into j;
 return jsonb_build_object('orderId',o.id,'leaseId',j.lease,'leaseExpiresAt',j.until_at,'attemptCount',j.attempts,
 'expectedBodyPdfPageCount',o.declared_body_pdf_page_count,'bookSnapshot',j.edition);
end $$;

create function public.fail_amuhon_preprint(p_order_id uuid,p_lease_id uuid,p_error_code text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.amuhon_preprint_jobs set state=case when attempts<3 and p_error_code in ('aozora_unavailable','storage_unavailable','processing_timeout','worker_unavailable') then 'queued' else 'failed' end,
 reason=case when p_error_code ~ '^[a-z_]{1,40}$' then p_error_code else 'internal_error' end,lease=null,until_at=null
 where order_id=p_order_id and lease=p_lease_id and until_at>now() and state='rendering';
 return found;
end $$;

create function public.complete_amuhon_preprint(p_order_id uuid,p_lease_id uuid,p_body_object_key text,p_cover_object_key text,
 p_body_pdf_page_count integer,p_body_pdf_sha256 text,p_cover_png_sha256 text,p_body_pdf_size_bytes integer,p_cover_png_size_bytes integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.amuhon_preprint_jobs; o public.amuhon_orders; prefix text:=p_order_id::text||'/'||p_lease_id::text||'/';
begin
 select * into strict o from public.amuhon_orders where id=p_order_id for update;
 select * into strict j from public.amuhon_preprint_jobs where order_id=p_order_id for update;
 if j.state<>'rendering' or j.lease is distinct from p_lease_id or j.until_at<=clock_timestamp()
 or o.status<>'draft' or o.files_validated_at is not null or o.draft_expires_at<=now() or o.book_snapshot is distinct from j.edition
 or o.declared_body_pdf_page_count is distinct from p_body_pdf_page_count
 or public._amuhon_valid_body_pdf_page_count_v1(p_body_pdf_page_count,j.edition) is not true
 or p_body_object_key is distinct from prefix||'body.pdf' or p_cover_object_key is distinct from prefix||'cover.png'
 or coalesce(p_body_pdf_sha256,'') !~ '^[a-f0-9]{64}$' or coalesce(p_cover_png_sha256,'') !~ '^[a-f0-9]{64}$'
 or coalesce(p_body_pdf_size_bytes,0) not between 1 and 40000000 or coalesce(p_cover_png_size_bytes,0) not between 1 and 40000000 then raise exception 'INVALID_RENDER'; end if;
 if public._amuhon_book_works_rights_approved_v1(j.edition->'works',true) is not true then
 perform public.fail_amuhon_preprint(p_order_id,p_lease_id,'rights_ineligible');
 return jsonb_build_object('state','rights_ineligible'); end if;
 update public.amuhon_preprint_jobs set state='ready',committed_lease=lease,lease=null,until_at=null,
 body_hash=p_body_pdf_sha256,cover_hash=p_cover_png_sha256 where order_id=p_order_id;
 update public.amuhon_orders set body_pdf_page_count=p_body_pdf_page_count,
 body_pdf_storage_path=p_body_object_key,cover_png_storage_path=p_cover_object_key,
 body_pdf_sha256=p_body_pdf_sha256,cover_png_sha256=p_cover_png_sha256,body_pdf_size_bytes=p_body_pdf_size_bytes,
 cover_png_size_bytes=p_cover_png_size_bytes,files_validated_at=now() where id=p_order_id;
 return jsonb_build_object('state','succeeded');
end $$;

create function public.amuhon_preprint_status(p_order_id uuid,p_upload_token_hash text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('state',case when o.status in ('cancelled','failed') or (o.status<>'paid' and o.draft_expires_at<=now()) then 'expired'
 when o.book_snapshot is distinct from j.edition or (j.state='ready' and
 (o.files_validated_at is null or o.body_pdf_page_count is distinct from o.declared_body_pdf_page_count
 or public._amuhon_valid_body_pdf_page_count_v1(o.body_pdf_page_count,j.edition) is not true
 or public._amuhon_order_price_for_version_v1(o.body_pdf_page_count,o.pricing_version) is null
 or o.body_pdf_sha256 is distinct from j.body_hash or o.cover_png_sha256 is distinct from j.cover_hash
 or o.body_pdf_storage_path is distinct from o.id::text||'/'||j.committed_lease::text||'/body.pdf'
 or o.cover_png_storage_path is distinct from o.id::text||'/'||j.committed_lease::text||'/cover.png')) then 'failed' else j.state end,'deliveryConfirmed',o.customer <> '{}'::jsonb,'digest',j.request_digest)
 from public.amuhon_preprint_jobs j join public.amuhon_orders o on j.order_id=o.id
 where o.id=p_order_id and o.upload_token_hash=p_upload_token_hash;
$$;

create or replace function public.enqueue_amuhon_order_pdf_render_after_paid()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.status is distinct from new.status and new.status='paid' and
 not exists(select from public.amuhon_preprint_jobs where order_id=new.id) then
 insert into public.amuhon_order_pdf_render_jobs(order_id) values(new.id) on conflict(order_id) do nothing;
 end if;
 return new;
end $$;
do $$
declare f regprocedure;
begin
 foreach f in array array[
 'public.prepare_amuhon_preprint(uuid,uuid,jsonb,jsonb,integer,text,text,integer,jsonb,text)'::regprocedure,
 'public.claim_amuhon_preprint(integer,integer)'::regprocedure,
 'public.fail_amuhon_preprint(uuid,uuid,text)'::regprocedure,
 'public.complete_amuhon_preprint(uuid,uuid,text,text,integer,text,text,integer,integer)'::regprocedure,
 'public.amuhon_preprint_status(uuid,text)'::regprocedure] loop
 execute format('revoke all on function %s from public, anon, authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
commit;
