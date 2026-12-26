begin;
-- Only the server sees the attempt identifiers. Re-read under lock before rotation.
create function public.amuhon_resume_context(p_order_id uuid,p_upload_token_hash text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.amuhon_orders; j public.amuhon_preprint_jobs; history jsonb;
begin
 select * into o from public.amuhon_orders where id=$1 and upload_token_hash=$2;
 if not found then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 select * into strict j from public.amuhon_preprint_jobs where order_id=o.id;
 if o.checkout_review_hold or exists(select from public.amuhon_payment_reviews where order_id=o.id)
    or exists(select from public.amuhon_checkout_payment_holds where order_id=o.id)
    or exists(select from public.amuhon_checkout_conflicts c join public.amuhon_checkout_attempts a using(attempt_id)
       where a.order_id=o.id)
 then return jsonb_build_object('state','review','paid',o.status='paid'); end if;
 if o.status='paid' then return '{"state":"paid"}'; end if;
 if o.stripe_payment_id is not null or exists(select from public.amuhon_stripe_webhook_events where order_id=o.id)
   or o.status not in ('preparing','ready_for_payment')
   or public.amuhon_preprint_status($1,$2)->>'state' is distinct from 'ready'
 then return '{"state":"unknown"}'; end if;
 if o.checkout_attempt_seq=0 then
   if exists(select from public.amuhon_checkout_attempts where order_id=o.id) then return '{"state":"unknown"}'; end if;
   if not j.track_checkout then return '{"state":"legacy"}'; end if;
   if o.stripe_checkout_attempt_id is null and o.stripe_checkout_started_at is null and
     o.stripe_checkout_session_id is null and o.stripe_checkout_livemode is null and
     o.stripe_checkout_url is null and o.stripe_checkout_expires_at is null then return '{"state":"ready"}'; end if;
   return '{"state":"unknown"}';
 end if;
 if not j.track_checkout or o.status<>'ready_for_payment' or o.stripe_checkout_livemode is not false
   or o.amount_minor is distinct from public._amuhon_order_price_for_version_v1(o.body_pdf_page_count,o.pricing_version)
   or o.shipping_minor is distinct from 0 or o.currency is distinct from 'JPY'
 then return '{"state":"unknown"}'; end if;
 select jsonb_agg(jsonb_build_object('id',a.attempt_id,'session',a.session_id,'intent',a.intent_id,
   'expiry',a.expires_epoch,'account',a.account_id,'state',a.state,'seq',a.seq,
   'retryUntil',extract(epoch from a.retry_before),'busyUntil',extract(epoch from a.dispatch_until),
   'count',a.dispatch_count) order by a.seq) into history
 from public.amuhon_checkout_attempts a where a.order_id=o.id
 having count(*)=o.checkout_attempt_seq and bool_and((
   a.request_version=3 and not a.livemode and
   (a.edition_digest,a.edition_lease,a.pages,a.body_hash,a.cover_hash,a.amount_yen,a.pricing_version,a.currency)
     is not distinct from (j.request_digest,j.committed_lease,o.body_pdf_page_count,j.body_hash,j.cover_hash,
       o.amount_minor,o.pricing_version,o.currency)
   and ((a.seq<o.checkout_attempt_seq and a.state='closed' and a.session_id is not null)
     or (a.seq=o.checkout_attempt_seq and a.state in ('reserved','dispatching','session')
       and (a.attempt_id,a.session_id,a.started_at) is not distinct from
         (o.stripe_checkout_attempt_id,o.stripe_checkout_session_id,o.stripe_checkout_started_at)
       and (a.session_id is null or (o.stripe_checkout_expires_at=to_timestamp(a.expires_epoch) and o.stripe_checkout_url is not null))))
 ) is true);
 if history is null then return '{"state":"unknown"}'; end if;
 return jsonb_build_object('state','tracked','history',history,'digest',j.request_digest,
   'price',o.pricing_version,'amount',o.amount_minor,'orderId',o.id);
end $$;

-- Preserve webhook-before-create handling and recognize only a locked session rotation.
create or replace function public._amuhon_capture_checkout_refs() returns trigger
language plpgsql security definer set search_path='' as $$
declare a public.amuhon_checkout_attempts;
begin
 if old.checkout_attempt_seq=0 and new.checkout_attempt_seq=0 then return new; end if;
 select * into a from public.amuhon_checkout_attempts
   where order_id=new.id and attempt_id=new.stripe_checkout_attempt_id for update;
 -- Clearing a Session is valid only during the locked rotation to a fresh reservation.
 if found and new.stripe_checkout_session_id is null and old.stripe_checkout_session_id is not null
    and new.stripe_checkout_url is null and new.stripe_checkout_expires_at is null
    and old.status='ready_for_payment' and new.status=old.status and new.stripe_payment_id is null
    and not new.checkout_review_hold and a.seq=old.checkout_attempt_seq+1 and a.seq=new.checkout_attempt_seq
    and a.state='reserved' and a.started_at=new.stripe_checkout_started_at and a.livemode=false
    and exists(select from public.amuhon_checkout_attempts prior where prior.order_id=new.id
      and prior.attempt_id=old.stripe_checkout_attempt_id and prior.state='closed'
      and prior.session_id=old.stripe_checkout_session_id and prior.expires_epoch<=extract(epoch from now()))
 then return new; end if;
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

-- A service-only assertion of Stripe GET results, bound to the exact reviewed history.
create function public.amuhon_renew_checkout(p_order_id uuid,p_upload_token_hash text,p_account_id text,
 p_checkout_attempt_id uuid,p_snapshot jsonb,p_expired jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; a public.amuhon_checkout_attempts; r jsonb; i int:=0; proof jsonb;
begin
 select * into o from public.amuhon_orders where id=$1 and upload_token_hash=$2 for update;
 if not found then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 perform 1 from public.amuhon_preprint_jobs where order_id=$1 for update;
 perform 1 from public.amuhon_checkout_attempts where order_id=$1 order by seq for update;
 if p_snapshot->>'state' is distinct from 'tracked' or public.amuhon_resume_context($1,$2) is distinct from p_snapshot
    or jsonb_array_length(p_expired) is distinct from o.checkout_attempt_seq or o.checkout_attempt_seq<1
    or p_account_id is null or p_checkout_attempt_id is null
 then raise exception 'CHECKOUT_HISTORY_UNKNOWN'; end if;
 for a in select * from public.amuhon_checkout_attempts where order_id=$1 order by seq loop
   proof:=p_expired->i;
   if a.account_id is distinct from p_account_id or a.expires_epoch>extract(epoch from now()) or a.session_id is null
      or proof is distinct from jsonb_build_object('session',a.session_id,'expiredUnpaid',true,
        'intent',proof->>'intent','canceledOrAbsent',true)
      or (a.intent_id is not null and a.intent_id is distinct from (proof->>'intent'))
   then raise exception 'CHECKOUT_HISTORY_UNKNOWN'; end if;
   update public.amuhon_checkout_attempts set state='closed',intent_id=proof->>'intent' where attempt_id=a.attempt_id;
   i:=i+1;
 end loop;
 insert into public.amuhon_checkout_attempts(attempt_id,order_id,seq,account_id,livemode,request_version,
   edition_digest,edition_lease,body_hash,cover_hash,pages,pricing_version,amount_yen,currency,
   started_at,expires_epoch,retry_before,state)
 select $4,$1,seq+1,$3,false,3,edition_digest,edition_lease,body_hash,cover_hash,pages,pricing_version,
   amount_yen,currency,now(),floor(extract(epoch from now()))::bigint+3600,now()+interval '30 minutes','reserved'
 from public.amuhon_checkout_attempts where attempt_id=o.stripe_checkout_attempt_id;
 update public.amuhon_orders set stripe_checkout_attempt_id=$4,stripe_checkout_started_at=now(),
   stripe_checkout_session_id=null,stripe_checkout_url=null,stripe_checkout_expires_at=null,
   checkout_attempt_seq=checkout_attempt_seq+1 where id=$1;
 r:=public.begin_amuhon_order_checkout_v3($1,$2,$4,false,$3);
 if r->>'state' is distinct from 'reserved' then raise exception 'CHECKOUT_HISTORY_UNKNOWN'; end if;
 return r;
end $$;
revoke all on function public.amuhon_resume_context(uuid,text),public.amuhon_renew_checkout(uuid,text,text,uuid,jsonb,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.amuhon_resume_context(uuid,text),public.amuhon_renew_checkout(uuid,text,text,uuid,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
