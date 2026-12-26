begin;
-- Older editions remain untracked. Never infer a clean payment history from NULLs.
alter table public.amuhon_preprint_jobs add column track_checkout boolean not null default false;
alter table public.amuhon_preprint_jobs alter column track_checkout set default true;
alter table public.amuhon_orders
  add column checkout_attempt_seq integer not null default 0 check (checkout_attempt_seq>=0),
  add column checkout_review_hold boolean not null default false;

create table public.amuhon_checkout_attempts (
  attempt_id uuid primary key,
  order_id uuid not null references public.amuhon_orders(id) on delete restrict,
  seq integer not null check (seq>0),
  unique(order_id,seq),
  account_id text check (account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean not null,
  request_version smallint not null check (request_version in (2,3)),
  check ((request_version=3)=(account_id is not null)),
  idempotency_key text generated always as
    ('amuhon-order-' || case when livemode then 'live' else 'test' end || '-' || order_id::text || '-' || attempt_id::text) stored unique,
  edition_digest text not null check (edition_digest ~ '^[a-f0-9]{64}$'),
  edition_lease uuid not null,
  body_hash text not null check (body_hash ~ '^[a-f0-9]{64}$'),
  cover_hash text not null check (cover_hash ~ '^[a-f0-9]{64}$'),
  pages integer not null check (pages between 24 and 500 and pages%2=0),
  pricing_version text not null,
  amount_yen bigint not null check (amount_yen>0),
  currency text not null check (currency='JPY'),
  started_at timestamptz not null,
  expires_epoch bigint not null,
  retry_before timestamptz not null,
  check (retry_before<=started_at+interval '30 minutes'),
  state text not null check (state in ('reserved','dispatching','session','paid','closed')),
  params_hash text check (params_hash ~ '^[a-f0-9]{64}$'),
  first_dispatch_at timestamptz,
  dispatch_until timestamptz,
  dispatch_count integer not null default 0 check (dispatch_count between 0 and 3),
  session_id text unique,
  intent_id text unique check (intent_id ~ '^pi_[A-Za-z0-9]+$'),
  check (session_id ~ (case when livemode then '^cs_live_[A-Za-z0-9]+$' else '^cs_test_[A-Za-z0-9]+$' end)),
  check (intent_id is null or session_id is not null),
  check (state<>'paid' or intent_id is not null),
  check (state='closed' or (state in ('session','paid'))=(session_id is not null)),
  check (request_version=2 or state in ('reserved','closed') or
    (params_hash is not null and first_dispatch_at is not null and dispatch_count>0)),
  -- This migration has no authority to release retention holds.
  deletion_hold boolean not null default true check (deletion_hold)
);
create unique index amuhon_checkout_one_active on public.amuhon_checkout_attempts(order_id)
  where state<>'closed';
alter table public.amuhon_checkout_attempts enable row level security;
revoke all on public.amuhon_checkout_attempts from public,anon,authenticated,service_role;

-- Keep the versioned pricing, owner token, mode, asset and original session checks.
alter function public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)
  rename to _amuhon_begin_checkout_core;
revoke all on function public._amuhon_begin_checkout_core(uuid,text,uuid,boolean)
  from public,anon,authenticated,service_role;

create function public._amuhon_reserve_checkout(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_livemode boolean,p_account_id text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 o public.amuhon_orders; j public.amuhon_preprint_jobs; a public.amuhon_checkout_attempts;
 result jsonb; first_attempt boolean;
begin
 select * into o from public.amuhon_orders where id=p_order_id for update;
 if not found or o.upload_token_hash is distinct from p_upload_token_hash or p_upload_token_hash is null
 then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 select * into j from public.amuhon_preprint_jobs where order_id=o.id for update;
 if j.track_checkout is not true then
   if p_account_id is not null or o.checkout_attempt_seq<>0 then raise exception 'CHECKOUT_HISTORY_UNKNOWN'; end if;
   return public._amuhon_begin_checkout_core(p_order_id,p_upload_token_hash,p_checkout_attempt_id,p_livemode);
 end if;
 first_attempt:=o.stripe_checkout_attempt_id is null;
 if o.checkout_review_hold or (first_attempt and (o.checkout_attempt_seq<>0 or o.stripe_checkout_started_at is not null
   or o.stripe_checkout_session_id is not null or o.stripe_payment_id is not null or o.stripe_checkout_url is not null
   or o.stripe_checkout_expires_at is not null or o.stripe_checkout_livemode is not null))
 then raise exception 'CHECKOUT_HISTORY_UNKNOWN'; end if;
 result:=public._amuhon_begin_checkout_core(p_order_id,p_upload_token_hash,p_checkout_attempt_id,p_livemode);
 if result->>'state'='paid' then return result; end if;
 select * into strict o from public.amuhon_orders where id=p_order_id;
 if o.draft_expires_at<=clock_timestamp() or o.customer='{}'::jsonb
   or public.amuhon_preprint_status(o.id,p_upload_token_hash)->>'state' is distinct from 'ready'
   or public._amuhon_book_works_rights_approved_v1(o.book_snapshot->'works',true) is not true
 then raise exception 'PREPRINT_NOT_READY'; end if;
 if first_attempt then
   update public.amuhon_orders set checkout_attempt_seq=checkout_attempt_seq+1 where id=o.id returning * into o;
   insert into public.amuhon_checkout_attempts(attempt_id,order_id,seq,account_id,livemode,request_version,
     edition_digest,edition_lease,body_hash,cover_hash,pages,pricing_version,amount_yen,currency,
     started_at,expires_epoch,retry_before,state)
   values(o.stripe_checkout_attempt_id,o.id,o.checkout_attempt_seq,p_account_id,p_livemode,
     case when p_account_id is null then 2 else 3 end,j.request_digest,j.committed_lease,j.body_hash,j.cover_hash,
     o.body_pdf_page_count,o.pricing_version,o.amount_minor,o.currency,o.stripe_checkout_started_at,
     floor(extract(epoch from o.stripe_checkout_started_at))::bigint+3600,
     o.stripe_checkout_started_at+interval '30 minutes','reserved');
 end if;
 select * into a from public.amuhon_checkout_attempts where attempt_id=o.stripe_checkout_attempt_id for update;
 if not found or (a.order_id,a.seq,a.account_id,a.livemode,a.edition_digest,a.edition_lease,a.body_hash,a.cover_hash,
    a.pages,a.pricing_version,a.amount_yen,a.currency,a.started_at,a.session_id)
   is distinct from (o.id,o.checkout_attempt_seq,p_account_id,p_livemode,j.request_digest,j.committed_lease,
    j.body_hash,j.cover_hash,o.body_pdf_page_count,o.pricing_version,o.amount_minor,o.currency,
    o.stripe_checkout_started_at,o.stripe_checkout_session_id) or a.state in ('closed','paid')
 then raise exception 'CHECKOUT_BINDING_MISMATCH'; end if;
 if a.session_id is null and (clock_timestamp()>=a.retry_before or clock_timestamp()<a.started_at
    or to_timestamp(a.expires_epoch)<=clock_timestamp()+interval '30 minutes')
 then raise exception 'CHECKOUT_SESSION_UNCERTAIN_REVIEW_REQUIRED'; end if;
 if a.request_version=2 then return result; end if;
 return result || jsonb_build_object('state',case when a.session_id is null then 'reserved' else 'session_available' end,
   'editionDigest',a.edition_digest,'expiresAtEpoch',a.expires_epoch,'requestVersion',a.request_version);
end $$;
revoke all on function public._amuhon_reserve_checkout(uuid,text,uuid,boolean,text)
  from public,anon,authenticated,service_role;

create function public.begin_amuhon_order_checkout_v2(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_livemode boolean
) returns jsonb language sql security definer set search_path='' as $$
 select public._amuhon_reserve_checkout($1,$2,$3,$4,null);
$$;

create function public.begin_amuhon_order_checkout_v3(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_livemode boolean,p_account_id text
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if p_account_id is null or p_account_id !~ '^acct_[A-Za-z0-9]+$' then raise exception 'CHECKOUT_ACCOUNT_REQUIRED'; end if;
 return public._amuhon_reserve_checkout($1,$2,$3,$4,$5);
end $$;

-- V3 callers send only after this second, short transaction commits. Lost responses
-- keep the same key, immutable request hash and expiry. No lease reset creates a new attempt.
create function public.claim_amuhon_checkout_dispatch(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_livemode boolean,
 p_account_id text,p_params_hash text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.amuhon_checkout_attempts; result jsonb; t timestamptz;
begin
 if p_account_id is null or p_params_hash is null or p_params_hash !~ '^[a-f0-9]{64}$'
 then raise exception 'CHECKOUT_REQUEST_INVALID'; end if;
 result:=public.begin_amuhon_order_checkout_v3($1,$2,$3,$4,$5);
 if result->>'state'<>'reserved' then return result; end if;
 select * into strict a from public.amuhon_checkout_attempts where order_id=p_order_id and attempt_id=p_checkout_attempt_id;
 if a.params_hash is not null and a.params_hash<>p_params_hash then raise exception 'CHECKOUT_PARAMETERS_CHANGED'; end if;
 t:=clock_timestamp();
 if t>=a.retry_before or t>=a.first_dispatch_at+interval '24 hours' or a.dispatch_count>=3
    or a.first_dispatch_at>t or to_timestamp(a.expires_epoch)<=t+interval '30 minutes'
 then return jsonb_build_object('state','review_required'); end if;
 if a.dispatch_until>t then return jsonb_build_object('state','busy'); end if;
 update public.amuhon_checkout_attempts set state='dispatching',params_hash=p_params_hash,
   first_dispatch_at=coalesce(first_dispatch_at,t),dispatch_until=least(t+interval '60 seconds',retry_before),
   dispatch_count=dispatch_count+1 where attempt_id=a.attempt_id returning * into a;
 return result || jsonb_build_object('state','create_session','idempotencyKey',a.idempotency_key,
   'dispatchUntil',a.dispatch_until,'generation',a.dispatch_count);
end $$;

-- Record both the v2 session RPC and a verified paid transition (including a
-- webhook arriving before the create response) in the order transaction.
create function public._amuhon_capture_checkout_refs() returns trigger
language plpgsql security definer set search_path='' as $$
declare a public.amuhon_checkout_attempts;
begin
 if old.checkout_attempt_seq=0 and new.checkout_attempt_seq=0 then return new; end if;
 select * into a from public.amuhon_checkout_attempts
   where order_id=new.id and attempt_id=new.stripe_checkout_attempt_id for update;
 if not found or a.seq<>new.checkout_attempt_seq or a.state='closed'
    or a.livemode is distinct from new.stripe_checkout_livemode
    or a.started_at is distinct from new.stripe_checkout_started_at
    or (a.amount_yen,a.currency,a.pricing_version,a.pages,a.body_hash,a.cover_hash)
      is distinct from (new.amount_minor,new.currency,new.pricing_version,new.body_pdf_page_count,new.body_pdf_sha256,new.cover_png_sha256)
    or new.stripe_checkout_session_id is null
    or new.stripe_checkout_expires_at is distinct from to_timestamp(a.expires_epoch)
    or (a.request_version=3 and a.first_dispatch_at is null)
    or (a.session_id is not null and a.session_id<>new.stripe_checkout_session_id)
    or (new.status='paid' and (new.stripe_payment_id is null or
      (a.intent_id is not null and a.intent_id<>new.stripe_payment_id)))
    or (new.status<>'paid' and new.stripe_payment_id is not null)
 then raise exception 'CHECKOUT_REFERENCE_CONFLICT'; end if;
 update public.amuhon_checkout_attempts set session_id=new.stripe_checkout_session_id,
   intent_id=coalesce(intent_id,new.stripe_payment_id),dispatch_until=null,
   state=case when new.status='paid' then 'paid' else 'session' end
 where attempt_id=a.attempt_id;
 return new;
end $$;
revoke all on function public._amuhon_capture_checkout_refs() from public,anon,authenticated,service_role;
create trigger capture_checkout_refs after update of stripe_checkout_session_id,stripe_payment_id,status
 on public.amuhon_orders for each row
 when (new.stripe_checkout_session_id is not null or old.stripe_checkout_session_id is not null or new.status='paid')
 execute function public._amuhon_capture_checkout_refs();

-- Capture conflicting observations without overwriting a canonical reference.
create table public.amuhon_checkout_conflicts(
  attempt_id uuid not null references public.amuhon_checkout_attempts(attempt_id) on delete restrict,
  session_id text not null, intent_id text, observed_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct(attempt_id,session_id,intent_id)
);
alter table public.amuhon_checkout_conflicts enable row level security;
revoke all on public.amuhon_checkout_conflicts from public,anon,authenticated,service_role;

alter function public.record_amuhon_order_checkout_session_v2(uuid,text,uuid,text,text,bigint,boolean)
  rename to _amuhon_record_checkout_core;
revoke all on function public._amuhon_record_checkout_core(uuid,text,uuid,text,text,bigint,boolean)
  from public,anon,authenticated,service_role;

create function public.record_amuhon_order_checkout_session_v2(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_session_id text,
 p_session_url text,p_expires_at_epoch bigint,p_livemode boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.amuhon_orders where id=p_order_id for update;
 if exists(select from public.amuhon_checkout_attempts where order_id=p_order_id and request_version=3)
 then raise exception 'CHECKOUT_BINDING_MISMATCH'; end if;
 return public._amuhon_record_checkout_core($1,$2,$3,$4,$5,$6,$7);
end $$;

create function public.record_amuhon_order_checkout_session_v3(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_session_id text,
 p_session_url text,p_expires_at_epoch bigint,p_livemode boolean,p_account_id text,p_intent_id text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; a public.amuhon_checkout_attempts; result jsonb;
begin
 select * into o from public.amuhon_orders where id=p_order_id for update;
 if not found or p_upload_token_hash is null or o.upload_token_hash is distinct from p_upload_token_hash
 then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 select * into a from public.amuhon_checkout_attempts where order_id=o.id and attempt_id=p_checkout_attempt_id for update;
 if not found or a.request_version<>3 or a.account_id is distinct from p_account_id
   or a.livemode is distinct from p_livemode or a.first_dispatch_at is null
   or p_session_id is null or p_session_id !~ (case when p_livemode then '^cs_live_[A-Za-z0-9]+$' else '^cs_test_[A-Za-z0-9]+$' end)
   or (p_intent_id is not null and p_intent_id !~ '^pi_[A-Za-z0-9]+$')
 then raise exception 'CHECKOUT_BINDING_MISMATCH'; end if;
 begin
   if o.checkout_review_hold or a.expires_epoch is distinct from p_expires_at_epoch
      or (a.session_id is not null and a.session_id<>p_session_id)
      or (a.intent_id is not null and p_intent_id is not null and a.intent_id<>p_intent_id)
   then raise exception using errcode='P4101'; end if;
   if to_timestamp(a.expires_epoch)<=clock_timestamp() then
     if a.state='paid' and o.status='paid' and a.session_id=p_session_id then
       return jsonb_build_object('state','paid');
     end if;
     raise exception using errcode='P4101';
   end if;
   result:=public._amuhon_record_checkout_core($1,$2,$3,$4,$5,$6,$7);
   if p_intent_id is not null then
     update public.amuhon_checkout_attempts set intent_id=p_intent_id where attempt_id=a.attempt_id and intent_id is null;
   end if;
   return result;
 exception when unique_violation or sqlstate 'P4101' then
   insert into public.amuhon_checkout_conflicts(attempt_id,session_id,intent_id)
     values(a.attempt_id,p_session_id,p_intent_id) on conflict do nothing;
   update public.amuhon_orders set checkout_review_hold=true where id=o.id;
   return jsonb_build_object('state','review_required');
 end;
end $$;

do $$
declare fn regprocedure;
begin
 foreach fn in array array[
  'public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)'::regprocedure,
  'public.begin_amuhon_order_checkout_v3(uuid,text,uuid,boolean,text)'::regprocedure,
  'public.claim_amuhon_checkout_dispatch(uuid,text,uuid,boolean,text,text)'::regprocedure,
  'public.record_amuhon_order_checkout_session_v2(uuid,text,uuid,text,text,bigint,boolean)'::regprocedure,
  'public.record_amuhon_order_checkout_session_v3(uuid,text,uuid,text,text,bigint,boolean,text,text)'::regprocedure
 ] loop
   execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
   execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
