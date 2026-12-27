begin;
-- Only signed event references, never an event body or customer data.
create table public.amuhon_refund_events (
 account_id text not null, livemode boolean not null, event_id text not null check(event_id ~ '^evt_[A-Za-z0-9]+$'),
 kind text not null check(kind in ('refund.created','refund.updated','refund.failed','charge.refund.updated','charge.refunded')),
 intent_id text not null check(intent_id ~ '^pi_[A-Za-z0-9]+$'),
 charge_id text not null check(charge_id ~ '^ch_[A-Za-z0-9]+$'),
 refund_id text check(refund_id ~ '^re_[A-Za-z0-9]+$'),
 amount_yen bigint not null check(amount_yen>0),
 received_at timestamptz not null default clock_timestamp(),
 primary key(account_id,livemode,event_id),
 check ((kind='charge.refunded')=(refund_id is null))
);
create index amuhon_refund_event_intent on public.amuhon_refund_events(intent_id);
alter table public.amuhon_refund_events enable row level security;
revoke all on public.amuhon_refund_events from public,anon,authenticated,service_role;

-- Include old sessions and exception records. Never infer a target from the amount.
create view public.amuhon_refund_targets with (security_invoker=true) as
 select id as oid,stripe_payment_id as pid,stripe_checkout_session_id as sid,stripe_checkout_livemode as live
 from public.amuhon_orders where stripe_payment_id is not null
 union
 select order_id,intent_id,session_id,livemode from public.amuhon_checkout_attempts where intent_id is not null
 union
 select h.order_id,h.intent_id,h.session_id,o.stripe_checkout_livemode
 from public.amuhon_checkout_payment_holds h join public.amuhon_orders o on o.id=h.order_id;
revoke all on public.amuhon_refund_targets from public,anon,authenticated,service_role;

create function public.amuhon_refund_targets_for_check(p_order_id uuid,p_account_id text,p_live boolean,p_event jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare ev public.amuhon_refund_events; target uuid:=p_order_id; candidate uuid; matches int:=0; items jsonb;
begin
 if not public._amuhon_payment_matches(p_account_id,p_live) or (p_order_id is null)=(p_event is null)
 then raise exception 'REFUND_CONTEXT_INVALID'; end if;
 if p_event is not null then
   insert into public.amuhon_refund_events(account_id,livemode,event_id,kind,intent_id,charge_id,refund_id,amount_yen)
   values(p_account_id,p_live,p_event->>'id',p_event->>'kind',p_event->>'intent',p_event->>'charge',
     p_event->>'refund',(p_event->>'amount')::bigint) on conflict do nothing;
   select * into strict ev from public.amuhon_refund_events where account_id=p_account_id
     and livemode=p_live and event_id=p_event->>'id';
   if p_event is distinct from jsonb_build_object('id',ev.event_id,'kind',ev.kind,'intent',ev.intent_id,
     'charge',ev.charge_id,'refund',ev.refund_id,'amount',ev.amount_yen)
   then raise exception 'REFUND_EVENT_CONFLICT'; end if;
   for candidate in select distinct oid from public.amuhon_refund_targets
      where pid=ev.intent_id and live=p_live order by oid loop
     update public.amuhon_orders set checkout_review_hold=true where id=candidate and stripe_checkout_livemode=p_live;
     if found then target:=candidate; matches:=matches+1; end if;
   end loop;
   if matches<>1 then return '{"state":"unresolved"}'; end if;
 end if;
 if not exists(select from public.amuhon_orders where id=target and stripe_checkout_livemode=p_live)
   or exists(select from public.amuhon_checkout_attempts where order_id=target
     and (livemode<>p_live or (request_version=3 and account_id is distinct from p_account_id)))
 then return '{"state":"unresolved"}'; end if;
 select jsonb_agg(jsonb_build_object('intent',t.pid,'session',t.sid,
    'known',exists(select from public.amuhon_refund_checks where order_id=target and intent_id=t.pid)
      or exists(select from public.amuhon_payment_reviews where order_id=target and kind in ('refund.failed','charge.refunded'))
      or exists(select from public.amuhon_refund_cases where order_id=target and closed_at is null
        and (candidate_intent is null or candidate_intent=t.pid)),
    'events',(select coalesce(jsonb_agg(jsonb_build_object('charge',charge_id,'refund',refund_id,'amount',amount_yen)),'[]')
      from public.amuhon_refund_events where intent_id=t.pid and livemode=p_live and account_id=p_account_id)))
 into items from public.amuhon_refund_targets t where t.oid=target and t.live=p_live
   and (p_event is null or t.pid=ev.intent_id);
 return jsonb_build_object('order',target,'items',items);
end $$;
revoke all on function public.amuhon_refund_targets_for_check(uuid,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.amuhon_refund_targets_for_check(uuid,text,boolean,jsonb) to service_role;

alter function public.get_amuhon_admin_order_detail(uuid) rename to _amuhon_before_refund_events;
revoke all on function public._amuhon_before_refund_events(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_detail(p_order_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select public._amuhon_before_refund_events($1)||jsonb_build_object('refundChecks',(
   select coalesce(jsonb_agg(jsonb_build_object('intent',c.intent_id,'result',c.result,
     'role',c.payment_role,'total',c.succeeded_yen,'at',c.started_at,
     'items',(select coalesce(jsonb_agg(jsonb_build_object('id',r.refund_id,'amount',r.amount_yen,'status',r.status)),'[]')
       from public.amuhon_refunds r where r.order_id=$1 and r.check_id=c.id))),'[]')
   from (select distinct on(intent_id) * from public.amuhon_refund_checks
     where order_id=$1 order by intent_id,started_at desc,id desc) c))
$$;
revoke all on function public.get_amuhon_admin_order_detail(uuid) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_detail(uuid) to service_role;
commit;
