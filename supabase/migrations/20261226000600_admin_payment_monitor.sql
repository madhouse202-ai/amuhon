begin;
-- Read local evidence only. Neither a missing webhook nor a second attempt proves a second charge.
create index if not exists amuhon_webhook_order_lookup on public.amuhon_stripe_webhook_events(order_id);
create index if not exists amuhon_review_order_lookup on public.amuhon_payment_reviews(order_id);
alter table public.amuhon_checkout_payment_holds add column observed_yen bigint;

-- Preserve the reported amount on new holds only. Never infer it from the order price.
alter function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)
 rename to _amuhon_link_payment_core;
create function public._amuhon_link_payment(
 oid uuid, token_hash text, aid uuid, sid text, expiry bigint, yen bigint, curr text, pid text,
 live boolean, evidence jsonb, eid text, kind text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 r:=public._amuhon_link_payment_core($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);
 if r->>'state'='review_required' and curr='jpy' and yen>0 then
   update public.amuhon_checkout_payment_holds set observed_yen=yen
    where order_id=oid and attempt_id=aid and session_id=sid and intent_id=pid
      and event_id is not distinct from eid and observed_yen is null and observed_at=now();
 end if;
 return r;
end $$;

create function public._amuhon_payment_state(o public.amuhon_orders)
returns text language plpgsql stable security definer set search_path='' as $$
declare a public.amuhon_checkout_attempts; j public.amuhon_preprint_jobs; n int;
begin
 if exists(select from public.amuhon_checkout_payment_holds where order_id=o.id and reason='MULTIPLE_PAYMENTS')
 then return 'multiple'; end if;
 if exists(select from public.amuhon_checkout_payment_holds where order_id=o.id and reason in ('REFERENCE_MISMATCH','EDITION_MISMATCH'))
   or exists(select from public.amuhon_checkout_conflicts c join public.amuhon_checkout_attempts t using(attempt_id) where t.order_id=o.id)
 then return 'mismatch'; end if;
 if o.checkout_review_hold or exists(select from public.amuhon_checkout_payment_holds where order_id=o.id)
    or exists(select from public.amuhon_payment_reviews where order_id=o.id)
 then return 'review'; end if;
 if (o.status<>'paid' and o.stripe_payment_id is not null)
    or exists(select from public.amuhon_stripe_webhook_events w where w.order_id=o.id and
      (o.status<>'paid' or w.checkout_session_id is distinct from o.stripe_checkout_session_id
       or w.livemode is distinct from o.stripe_checkout_livemode))
 then return 'mismatch'; end if;
 if o.status='paid' and (o.stripe_payment_id is null or o.stripe_checkout_session_id is null
    or o.stripe_checkout_livemode is null or o.amount_minor is null) then return 'unknown'; end if;
 if o.status='paid' and (o.currency is distinct from 'JPY' or o.shipping_minor is distinct from 0
    or o.amount_minor is distinct from public._amuhon_order_price_for_version_v1(o.body_pdf_page_count,o.pricing_version))
 then return 'mismatch'; end if;
 select count(*) into n from public.amuhon_checkout_attempts where order_id=o.id;
 if n<>o.checkout_attempt_seq then return 'unknown'; end if;
 select * into j from public.amuhon_preprint_jobs where order_id=o.id;
 if n>0 then
   select * into a from public.amuhon_checkout_attempts where order_id=o.id and seq=n;
   if not found or j.track_checkout is not true or exists(select from public.amuhon_checkout_attempts t
     where t.order_id=o.id and (t.seq>n or (t.seq<n and (t.state<>'closed' or t.session_id is null))))
   then return 'unknown'; end if;
   if (a.attempt_id,a.livemode,a.session_id,a.started_at,a.amount_yen,a.currency,a.pricing_version,a.pages,
       a.edition_digest,a.edition_lease,a.body_hash,a.cover_hash)
      is distinct from (o.stripe_checkout_attempt_id,o.stripe_checkout_livemode,o.stripe_checkout_session_id,
       o.stripe_checkout_started_at,o.amount_minor,o.currency,o.pricing_version,o.body_pdf_page_count,
       j.request_digest,j.committed_lease,o.body_pdf_sha256,o.cover_png_sha256)
     or j.edition is distinct from o.book_snapshot or j.body_hash is distinct from a.body_hash or j.cover_hash is distinct from a.cover_hash
     or a.state='closed' or (a.state='paid')<>(o.status='paid')
     or (a.state='paid' and a.intent_id is distinct from o.stripe_payment_id)
     or (a.session_id is not null and o.stripe_checkout_expires_at is distinct from to_timestamp(a.expires_epoch))
   then return 'mismatch'; end if;
   if a.session_id is null and (now()>=a.retry_before or (a.dispatch_count>=3 and a.dispatch_until<=now()))
   then return 'unknown'; end if;
 elsif j.track_checkout and (o.status='paid' or o.stripe_checkout_attempt_id is not null or o.stripe_checkout_session_id is not null)
 then return 'unknown';
 end if;
 if o.status='paid' then return 'paid'; end if;
 if o.stripe_checkout_attempt_id is not null or o.stripe_checkout_session_id is not null then
   if o.stripe_checkout_attempt_id is null or o.stripe_checkout_started_at is null
      or (o.stripe_checkout_session_id is null and o.stripe_checkout_started_at<=now()-interval '30 minutes')
   then return 'unknown'; end if;
   return 'pending';
 end if;
 return 'unpaid';
end $$;

-- Keep the existing operator queue intact. Apply filters before paging, including older incidents.
create function public.amuhon_admin_payment_list(p_filter text,p_offset integer)
returns jsonb language sql stable security definer set search_path='' as $$
 with items as materialized (
   select id,created_at,book_snapshot->>'title' as title,body_pdf_page_count,amount_minor,currency,status,
     printer_submission_status,public._amuhon_payment_state(o) as category from public.amuhon_orders o
 ), filtered as (
   select * from items where p_filter='all' or category=p_filter or
     (p_filter='attention' and category in ('review','multiple','unknown','mismatch'))
 ), page as (
   select * from filtered order by created_at desc,id limit 200 offset p_offset
 )
 select jsonb_build_object('attention',(select count(*) from items where category in ('review','multiple','unknown','mismatch')),
   'total',(select count(*) from filtered),'orders',coalesce(jsonb_agg(jsonb_build_object(
     'id',id,'orderNumber','AMU-'||to_char(created_at,'YYYYMMDD')||'-'||upper(substr(replace(id::text,'-',''),1,8)),
     'title',title,'pageCount',body_pdf_page_count,'amountYen',amount_minor,'currency',currency,
     'paymentStatus',status,'paymentState',category,'fulfillmentStatus',printer_submission_status,
     'createdAt',created_at) order by created_at desc,id),'[]')) from page;
$$;

alter function public.get_amuhon_admin_order_detail(uuid) rename to _amuhon_admin_detail_core;
revoke all on function public._amuhon_admin_detail_core(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_detail(p_order_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; details jsonb; category text; history jsonb;
begin
 select * into o from public.amuhon_orders where id=$1;
 if not found then return null; end if;
 details:=public._amuhon_admin_detail_core($1);
 category:=public._amuhon_payment_state(o);
 select coalesce(jsonb_agg(jsonb_build_object(
   'at',at_time,'kind',kind,'amount',amount,'attempt',attempt,
   'session',case when session_id ~ '^cs_(test|live)_[A-Za-z0-9]+$' then session_id end,
   'intent',case when intent_id ~ '^pi_[A-Za-z0-9]+$' then intent_id end,
   'event',case when event_id ~ '^evt_[A-Za-z0-9]+$' then event_id end
 ) order by at_time,kind),'[]') into history from (
   select started_at at_time,state kind,amount_yen amount,attempt_id attempt,session_id,intent_id,null::text event_id
     from public.amuhon_checkout_attempts where order_id=$1
   union all select o.stripe_checkout_started_at,'legacy',o.amount_minor,o.stripe_checkout_attempt_id,
     o.stripe_checkout_session_id,o.stripe_payment_id,null where o.checkout_attempt_seq=0 and
       (o.stripe_checkout_attempt_id is not null or o.stripe_payment_id is not null or o.stripe_checkout_session_id is not null)
   union all select processed_at,'webhook',null,null,checkout_session_id,null,event_id
     from public.amuhon_stripe_webhook_events where order_id=$1
   union all select observed_at,reason,observed_yen,attempt_id,session_id,intent_id,event_id
     from public.amuhon_checkout_payment_holds where order_id=$1
   union all select c.observed_at,'conflict',null,c.attempt_id,c.session_id,c.intent_id,null
     from public.amuhon_checkout_conflicts c join public.amuhon_checkout_attempts t using(attempt_id) where t.order_id=$1
   union all select recorded_at,kind,amount_yen,null,null,o.stripe_payment_id,event_id
     from public.amuhon_payment_reviews where order_id=$1
 ) evidence;
 return details||jsonb_build_object('paymentState',category,'paymentHistory',history,
    'canDownloadAssets',category='paid' and (details->>'canDownloadAssets')::boolean);
end $$;

-- Re-evaluate at the action boundary, even if the operator opened the page before a late event.
create or replace function public.guard_amuhon_submission_review() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.printer_submission_status in ('processing','submitted','shipped')
   and public._amuhon_payment_state(new) is distinct from 'paid'
 then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
 return new;
end $$;

alter function public._amuhon_order_print_assets_ready_v1(uuid) rename to _amuhon_assets_before_payment_check;
create function public._amuhon_order_print_assets_ready_v1(p_order_id uuid)
returns boolean language sql security definer set search_path='' as $$
 select exists(select from public.amuhon_orders o where id=$1 and public._amuhon_payment_state(o)='paid')
   and public._amuhon_assets_before_payment_check($1);
$$;

alter function public._amuhon_reserve_checkout(uuid,text,uuid,boolean,text) rename to _amuhon_reserve_before_payment_check;
create function public._amuhon_reserve_checkout(
 p_order_id uuid,p_upload_token_hash text,p_checkout_attempt_id uuid,p_livemode boolean,p_account_id text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 select * into o from public.amuhon_orders where id=$1 and upload_token_hash=$2 for update;
 if not found then raise exception 'ORDER_NOT_AUTHORIZED'; end if;
 if public._amuhon_payment_state(o) not in ('unpaid','pending','paid')
 then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
 return public._amuhon_reserve_before_payment_check($1,$2,$3,$4,$5);
end $$;

revoke all on function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text),
 public._amuhon_payment_state(public.amuhon_orders),public._amuhon_order_print_assets_ready_v1(uuid),
 public._amuhon_reserve_checkout(uuid,text,uuid,boolean,text),
 public.get_amuhon_admin_order_detail(uuid),public.amuhon_admin_payment_list(text,integer)
 from public,anon,authenticated,service_role;
grant execute on function public.get_amuhon_admin_order_detail(uuid),public.amuhon_admin_payment_list(text,integer)
 to service_role;
notify pgrst,'reload schema';
commit;
