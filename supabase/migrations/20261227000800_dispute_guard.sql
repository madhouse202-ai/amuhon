begin;
-- Signed events only. Never store raw Stripe payloads or customer details.
create table public.amuhon_dispute_events(
 event_id text primary key check(event_id ~ '^evt_[A-Za-z0-9]+$'),
 account_id text not null, livemode boolean not null,
 dispute_id text check(dispute_id ~ '^dp_[A-Za-z0-9]+$'),
 intent_id text check(intent_id ~ '^pi_[A-Za-z0-9]+$'),
 amount_yen bigint not null check(amount_yen>0),
 confirmed boolean not null default false,
 received_at timestamptz not null default now(),
 check(not confirmed or intent_id is not null)
);
create index amuhon_dispute_target on public.amuhon_dispute_events(intent_id,livemode,account_id);
alter table public.amuhon_dispute_events enable row level security;
revoke all on public.amuhon_dispute_events from public,anon,authenticated,service_role;

-- Called under the same PI lock as incoming payments and refunds.
create function public._amuhon_apply_disputes(pid text,live boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.amuhon_payment_reviews(event_id,order_id,kind,amount_yen)
 select d.event_id,o.id,'charge.dispute.created',d.amount_yen
 from public.amuhon_dispute_events d join public.amuhon_orders o
 on o.stripe_payment_id=d.intent_id and o.stripe_checkout_livemode=d.livemode
 where d.intent_id=pid and d.livemode=live and d.confirmed
 and public._amuhon_payment_matches(d.account_id,live) and o.status='paid'
 and o.currency='JPY' and o.amount_minor>=d.amount_yen
 and exists(select from public.amuhon_preprint_jobs j where j.order_id=o.id)
 and ((not live and o.checkout_attempt_seq=0) or exists(
   select from public.amuhon_checkout_attempts a where a.order_id=o.id and a.intent_id=pid
    and a.account_id=d.account_id and a.livemode=live and a.state='paid'))
 on conflict(event_id) do nothing;
end $$;
revoke all on function public._amuhon_apply_disputes(text,boolean) from public,anon,authenticated,service_role;

create function public.amuhon_capture_dispute(p_event text,p_account_id text,p_live boolean,
 p_dispute text,p_intent text,p_yen bigint,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.amuhon_dispute_events;
begin
 -- Fulfillment takes FOR SHARE on this singleton before locking an order.
 perform from public.amuhon_payment_environment where account_id=$2 and livemode=$3 for update;
 if not found then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 if p_intent is not null then
   perform pg_advisory_xact_lock(hashtextextended('refund:'||p_intent,0));
 end if;
 insert into public.amuhon_dispute_events as e(event_id,account_id,livemode,dispute_id,intent_id,amount_yen,confirmed)
 values($1,$2,$3,$4,$5,$6,$7)
 on conflict(event_id) do update set confirmed=e.confirmed or excluded.confirmed,
   intent_id=coalesce(e.intent_id,excluded.intent_id)
 where e.account_id=$2 and e.livemode=$3 and e.amount_yen=$6 and e.dispute_id is not distinct from $4
   and (e.intent_id is null or $5 is null or e.intent_id=$5)
 returning * into d;
 if not found then raise exception 'DISPUTE_REFERENCE_CONFLICT'; end if;
 if p_confirmed then perform public._amuhon_apply_disputes(p_intent,p_live); end if;
 return jsonb_build_object('stored',true,'confirmed',d.confirmed);
end $$;
revoke all on function public.amuhon_capture_dispute(text,text,boolean,text,text,bigint,boolean) from public,anon,authenticated;
grant execute on function public.amuhon_capture_dispute(text,text,boolean,text,text,bigint,boolean) to service_role;

alter function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)
 rename to _amuhon_before_dispute_link;
create function public._amuhon_link_payment(
 oid uuid, token_hash text, aid uuid, sid text, expiry bigint, yen bigint, curr text, pid text,
 live boolean, evidence jsonb, eid text, kind text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 r:=public._amuhon_before_dispute_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);
 perform public._amuhon_apply_disputes(pid,live);
 return r;
end $$;
revoke all on function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)
 from public,anon,authenticated,service_role;

-- Unknown PI blocks fulfillment within the pinned environment until identified.
alter function public._amuhon_payment_state(public.amuhon_orders) rename to _amuhon_before_dispute_state;
create function public._amuhon_payment_state(o public.amuhon_orders)
returns text language plpgsql stable security definer set search_path='' as $$
declare s text:=public._amuhon_before_dispute_state(o);
begin
 if s='paid' and exists(select from public.amuhon_dispute_events d
    where d.livemode=o.stripe_checkout_livemode and public._amuhon_payment_matches(d.account_id,d.livemode)
    and (d.intent_id is null or d.intent_id=o.stripe_payment_id))
 then return 'review'; end if;
 return s;
end $$;
revoke all on function public._amuhon_payment_state(public.amuhon_orders) from public,anon,authenticated,service_role;
commit;
