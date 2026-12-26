begin;
-- Exceptions to normal settlement only. Never replace the canonical receipt.
create table public.amuhon_checkout_payment_holds (
 order_id uuid not null references public.amuhon_orders(id),
 attempt_id uuid not null, session_id text not null, intent_id text not null,
 event_id text unique, reason text not null, observed_at timestamptz not null default now(),
 unique nulls not distinct(order_id,attempt_id,session_id,intent_id,event_id)
);
alter table public.amuhon_checkout_payment_holds enable row level security;
revoke all on public.amuhon_checkout_payment_holds from public,anon,authenticated,service_role;

alter function public.apply_amuhon_stripe_checkout_paid_v2(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean)
 rename to _amuhon_paid_event_core;
alter function public.reconcile_amuhon_stripe_checkout_paid_v1(uuid,text,uuid,text,bigint,bigint,text,text,boolean)
 rename to _amuhon_paid_return_core;
alter function public.get_amuhon_order_payment_reconciliation_v1(uuid,text) rename to _amuhon_payment_context_core;

create function public.get_amuhon_order_payment_reconciliation_v1(
 p_order_id uuid,p_upload_token_hash text,p_requested_session_id text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb; a public.amuhon_checkout_attempts;
begin
 r:=public._amuhon_payment_context_core($1,$2);
 if p_requested_session_id is not null and p_requested_session_id is distinct from (r->>'sessionId') then
   select * into a from public.amuhon_checkout_attempts where order_id=$1 and session_id=$3;
   if found then
     r:=r||jsonb_build_object('historical',true,'sessionId',a.session_id,'attemptId',a.attempt_id,
       'sessionExpiresAtEpoch',a.expires_epoch,'livemode',a.livemode,'amountYen',a.amount_yen);
   end if;
 end if;
 return r;
end $$;

create function public._amuhon_link_payment(
 oid uuid, token_hash text, aid uuid, sid text, expiry bigint, yen bigint, curr text, pid text,
 live boolean, evidence jsonb, eid text, kind text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 o public.amuhon_orders; a public.amuhon_checkout_attempts; j public.amuhon_preprint_jobs;
 reason_code text; held public.amuhon_checkout_payment_holds;
begin
 select * into o from public.amuhon_orders where id=oid for update;
 if not found or (eid is null and (token_hash is null or o.upload_token_hash is distinct from token_hash))
 then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 if aid is null or live is null or sid is null or pid is null or pid !~ '^pi_[A-Za-z0-9]+$'
    or sid !~ (case when live then '^cs_live_[A-Za-z0-9]+$' else '^cs_test_[A-Za-z0-9]+$' end)
    or (eid is not null and (eid !~ '^evt_[A-Za-z0-9]+$' or kind is distinct from 'checkout.session.completed'))
 then raise exception 'INVALID_PAYMENT_REFERENCE'; end if;

 select * into j from public.amuhon_preprint_jobs where order_id=oid for update;
 if o.checkout_attempt_seq>0 or j.track_checkout or evidence is not null then
   select * into a from public.amuhon_checkout_attempts where order_id=oid and attempt_id=aid for update;
   if eid is not null then
     select * into held from public.amuhon_checkout_payment_holds where event_id=eid;
     if found then
       if (held.order_id,held.attempt_id,held.session_id,held.intent_id) is distinct from (oid,aid,sid,pid)
         then raise exception 'STRIPE_EVENT_ID_CONFLICT'; end if;
       return jsonb_build_object('state','review_required','orderId',oid);
     end if;
   end if;
   if a.attempt_id is null or j.track_checkout is not true or a.seq>o.checkout_attempt_seq
      or a.livemode is distinct from live or (a.expires_epoch,a.amount_yen,lower(a.currency))
        is distinct from (expiry,yen,curr)
      or (a.session_id is not null and a.session_id<>sid)
      or (a.intent_id is not null and a.intent_id<>pid)
      or (a.request_version=3 and (a.first_dispatch_at is null or
         evidence is distinct from jsonb_build_object('account',a.account_id,'edition',a.edition_digest,
           'price',a.pricing_version,'verified',true)))
      or (a.request_version=2 and evidence is not null)
   then reason_code:='REFERENCE_MISMATCH';
   elsif a.state='closed' or aid is distinct from o.stripe_checkout_attempt_id or a.seq<>o.checkout_attempt_seq
   then reason_code:='LATE_PAYMENT';
   elsif j.state is distinct from 'ready' or j.edition is distinct from o.book_snapshot
      or (a.edition_digest,a.edition_lease,a.body_hash,a.cover_hash,a.pages,a.pricing_version,a.amount_yen,a.currency)
       is distinct from (j.request_digest,j.committed_lease,j.body_hash,j.cover_hash,o.body_pdf_page_count,
         o.pricing_version,o.amount_minor,o.currency)
      or (a.body_hash,a.cover_hash,a.livemode,a.started_at)
       is distinct from (o.body_pdf_sha256,o.cover_png_sha256,o.stripe_checkout_livemode,o.stripe_checkout_started_at)
      or o.status not in ('ready_for_payment','paid')
   then reason_code:='EDITION_MISMATCH';
   elsif o.status='paid' and o.stripe_checkout_session_id=sid and o.stripe_payment_id=pid then
     -- A retry of the canonical receipt after a conflict is still a duplicate.
     -- The core checks event identity. It never clears the independent hold.
     if eid is not null then
       return public._amuhon_paid_event_core(eid,kind,oid,aid,sid,expiry,yen,curr,pid,live);
     end if;
     return public._amuhon_paid_return_core(oid,token_hash,aid,sid,expiry,yen,curr,pid,live);
   elsif o.checkout_review_hold then reason_code:='REVIEW_PENDING';
   end if;
   if (o.stripe_payment_id is not null and o.stripe_payment_id<>pid)
     or exists(select from public.amuhon_checkout_payment_holds h where h.order_id=oid and h.intent_id<>pid)
   then reason_code:='MULTIPLE_PAYMENTS'; end if;
   if reason_code is not null then
     insert into public.amuhon_checkout_payment_holds(order_id,attempt_id,session_id,intent_id,event_id,reason)
       values(oid,aid,sid,pid,eid,reason_code) on conflict(order_id,attempt_id,session_id,intent_id,event_id) do nothing;
     update public.amuhon_orders set checkout_review_hold=true where id=oid and not checkout_review_hold;
     return jsonb_build_object('state','review_required','orderId',oid);
   end if;
 end if;
 -- Preserve the existing versioned price checks, status transition, outbox and AFTER trigger.
 if eid is not null then
   return public._amuhon_paid_event_core(eid,kind,oid,aid,sid,expiry,yen,curr,pid,live);
 end if;
 return public._amuhon_paid_return_core(oid,token_hash,aid,sid,expiry,yen,curr,pid,live);
end $$;

create function public.apply_amuhon_stripe_checkout_paid_v2(
 p_event_id text,p_event_type text,p_order_id uuid,p_checkout_attempt_id uuid,p_session_id text,
 p_session_expires_at_epoch bigint,p_amount_total bigint,p_currency text,p_payment_intent_id text,
 p_livemode boolean,p_evidence jsonb default null
) returns jsonb language sql security definer set search_path='' as $$
 select public._amuhon_link_payment($3,null,$4,$5,$6,$7,$8,$9,$10,$11,$1,$2);
$$;
create function public.reconcile_amuhon_stripe_checkout_paid_v1(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_session_id text,
 p_session_expires_at_epoch bigint,p_amount_total bigint,p_currency text,p_payment_intent_id text,
 p_livemode boolean,p_evidence jsonb default null
) returns jsonb language sql security definer set search_path='' as $$
 select public._amuhon_link_payment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null);
$$;

create or replace function public.guard_amuhon_submission_review() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.printer_submission_status in ('processing','submitted','shipped') and
   (new.checkout_review_hold or exists(select from public.amuhon_payment_reviews where order_id=new.id))
 then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
 return new;
end $$;
do $$
declare fn regprocedure;
begin
 foreach fn in array array[
  'public._amuhon_paid_event_core(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean)'::regprocedure,
  'public._amuhon_paid_return_core(uuid,text,uuid,text,bigint,bigint,text,text,boolean)'::regprocedure,
  'public._amuhon_payment_context_core(uuid,text)'::regprocedure,
  'public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)'::regprocedure
 ] loop
   execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
 end loop;
 foreach fn in array array[
  'public.apply_amuhon_stripe_checkout_paid_v2(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean,jsonb)'::regprocedure,
  'public.reconcile_amuhon_stripe_checkout_paid_v1(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb)'::regprocedure,
  'public.get_amuhon_order_payment_reconciliation_v1(uuid,text,text)'::regprocedure
 ] loop
   execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
   execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
