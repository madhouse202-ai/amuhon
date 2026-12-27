begin;

-- Both paths take the same transaction lock even when the PI has no order yet.
alter function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)
 rename to _amuhon_link_before_refund_guard;
create function public._amuhon_link_payment(
 oid uuid, token_hash text, aid uuid, sid text, expiry bigint, yen bigint, curr text, pid text,
 live boolean, evidence jsonb, eid text, kind text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended('refund:'||pid,0));
 r:=public._amuhon_link_before_refund_guard($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12);
 update public.amuhon_orders o set checkout_review_hold=true
 where o.id=oid and not o.checkout_review_hold and o.status='paid'
   and o.stripe_payment_id=pid and o.stripe_checkout_livemode=live
   and exists(select from public.amuhon_refund_events e where e.intent_id=pid and e.livemode=live
     and public._amuhon_payment_matches(e.account_id,live)
     and (e.account_id=evidence->>'account' or (not live and evidence is null)));
 return r;
end $$;
revoke all on function public._amuhon_link_payment(uuid,text,uuid,text,bigint,bigint,text,text,boolean,jsonb,text,text)
 from public,anon,authenticated,service_role;

-- Temporary scan barrier. No TTL; only a successful scan of the current targets can clear it.
create table public.amuhon_refund_scans(
 order_id uuid primary key references public.amuhon_orders(id),
 ticket uuid not null, started_at timestamptz not null, targets jsonb not null
);
alter table public.amuhon_refund_scans enable row level security;
revoke all on public.amuhon_refund_scans from public,anon,authenticated,service_role;

create function public._amuhon_scan_targets(oid_in uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_array(pid,sid,live) order by pid,sid,live),'[]')
 from public.amuhon_refund_targets where oid=oid_in
$$;
revoke all on function public._amuhon_scan_targets(uuid) from public,anon,authenticated,service_role;

alter function public.amuhon_refund_targets_for_check(uuid,text,boolean,jsonb) rename to _amuhon_refund_targets_core;
revoke all on function public._amuhon_refund_targets_core(uuid,text,boolean,jsonb) from public,anon,authenticated,service_role;
create function public.amuhon_refund_targets_for_check(p_order_id uuid,p_account_id text,p_live boolean,p_event jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare scan uuid:=gen_random_uuid(); r jsonb;
begin
 if p_event is not null then
   perform pg_advisory_xact_lock(hashtextextended('refund:'||(p_event->>'intent'),0));
   return public._amuhon_refund_targets_core($1,$2,$3,$4);
 end if;
 perform from public.amuhon_orders where id=$1 and stripe_checkout_livemode=$3 for update;
 if not found then raise exception 'REFUND_CONTEXT_INVALID'; end if;
 insert into public.amuhon_refund_scans values($1,scan,clock_timestamp(),public._amuhon_scan_targets($1))
 on conflict(order_id) do update set ticket=excluded.ticket,started_at=excluded.started_at,targets=excluded.targets;
 r:=public._amuhon_refund_targets_core($1,$2,$3,$4);
 return r||jsonb_build_object('scan',scan);
end $$;

create function public.finish_amuhon_refund_scan(p_order_id uuid,p_account_id text,p_live boolean,p_scan uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform from public.amuhon_orders where id=$1 and stripe_checkout_livemode=$3 for update;
 if not found or not public._amuhon_payment_matches($2,$3) then raise exception 'REFUND_CONTEXT_INVALID'; end if;
 delete from public.amuhon_refund_scans where order_id=$1 and ticket=$4
   and targets<>'[]' and targets=public._amuhon_scan_targets($1);
 return jsonb_build_object('finished',found);
end $$;
revoke all on function public.amuhon_refund_targets_for_check(uuid,text,boolean,jsonb),
 public.finish_amuhon_refund_scan(uuid,text,boolean,uuid) from public,anon,authenticated;
grant execute on function public.amuhon_refund_targets_for_check(uuid,text,boolean,jsonb),
 public.finish_amuhon_refund_scan(uuid,text,boolean,uuid) to service_role;

alter function public._amuhon_payment_state(public.amuhon_orders) rename to _amuhon_before_scan_state;
create function public._amuhon_payment_state(o public.amuhon_orders)
returns text language plpgsql stable security definer set search_path='' as $$
declare s text:=public._amuhon_before_scan_state(o);
begin
 if s in ('paid','pending') and exists(select from public.amuhon_refund_scans where order_id=o.id)
 then return 'review'; end if;
 return s;
end $$;
revoke all on function public._amuhon_payment_state(public.amuhon_orders) from public,anon,authenticated,service_role;

alter function public.get_amuhon_admin_order_detail(uuid) rename to _amuhon_before_scan_detail;
revoke all on function public._amuhon_before_scan_detail(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_detail(p_order_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select public._amuhon_before_scan_detail($1)||jsonb_build_object('refundScanPending',
   exists(select from public.amuhon_refund_scans where order_id=$1))
$$;
revoke all on function public.get_amuhon_admin_order_detail(uuid) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_detail(uuid) to service_role;

create or replace function public.amuhon_order_receipt(p_order_id uuid,p_upload_token_hash text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('title',book_snapshot->>'title','createdAt',created_at,
 'orderNumber','AMU-'||to_char(created_at,'YYYYMMDD')||'-'||upper(left(id::text,8)),
 'review',checkout_review_hold or exists(select from public.amuhon_payment_reviews where order_id=o.id)
   or exists(select from public.amuhon_checkout_payment_holds where order_id=o.id),
 'fulfillable',status='paid' and public._amuhon_payment_state(o)='paid')
 from public.amuhon_orders o where id=p_order_id and upload_token_hash=p_upload_token_hash;
$$;
commit;
