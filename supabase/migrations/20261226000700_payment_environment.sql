begin;
-- No seed. The DB owner pins one account/mode per project after separate approval.
create table public.amuhon_payment_environment (
 singleton boolean primary key default true check(singleton),
 account_id text not null check(account_id ~ '^acct_[A-Za-z0-9]+$'),
 livemode boolean not null
);
alter table public.amuhon_payment_environment enable row level security;
revoke all on public.amuhon_payment_environment from public,anon,authenticated,service_role;

create function public._amuhon_payment_matches(account text, live boolean)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.amuhon_payment_environment e
   where e.livemode=$2 and e.account_id=$1);
$$;
revoke all on function public._amuhon_payment_matches(text,boolean) from public,anon,authenticated,service_role;

create function public.amuhon_check_payment_environment(p_account_id text,p_live boolean)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('matched',public._amuhon_payment_matches($1,$2));
$$;
revoke all on function public.amuhon_check_payment_environment(text,boolean) from public,anon,authenticated;
grant execute on function public.amuhon_check_payment_environment(text,boolean) to service_role;

-- Retain existing lock order, eligibility, history and idempotency checks. Abort on drift.
do $migration$
declare f regprocedure; src text; item record;
begin
 for item in select * from (values
 ('_amuhon_reserve_checkout','if public._amuhon_payment_state(o)', $s$
 if not public._amuhon_payment_matches(p_account_id,p_livemode) and
    not (p_livemode is false and p_account_id is null and
      exists(select from public.amuhon_payment_environment where not livemode))
 then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 if public._amuhon_payment_state(o)$s$),
 ('record_amuhon_order_checkout_session_v2','perform 1 from public.amuhon_orders',$s$
 if p_livemode is not false or not exists(select from public.amuhon_payment_environment where not livemode)
 then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 perform 1 from public.amuhon_orders$s$),
 ('record_amuhon_order_checkout_session_v3','select * into o from public.amuhon_orders',$s$
 if not public._amuhon_payment_matches(p_account_id,p_livemode)
 then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 select * into o from public.amuhon_orders$s$),
 ('_amuhon_link_payment','r:=public._amuhon_link_payment_core',$s$
 if not public._amuhon_payment_matches(evidence->>'account',live) and
    not (live is false and evidence is null and
      exists(select from public.amuhon_payment_environment where not livemode))
 then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 if live and not exists(select from public.amuhon_checkout_attempts a
     where a.order_id=oid and a.attempt_id=aid and a.request_version=3
       and a.livemode and a.account_id=evidence->>'account')
 then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 r:=public._amuhon_link_payment_core$s$),
 ('amuhon_resume_context','o.stripe_checkout_livemode is not false','o.stripe_checkout_livemode is null'),
 ('amuhon_resume_context','and not a.livemode and','and a.livemode=o.stripe_checkout_livemode and public._amuhon_payment_matches(a.account_id,a.livemode) and'),
 ('_amuhon_capture_checkout_refs','a.livemode=false','a.livemode=new.stripe_checkout_livemode and a.livemode=old.stripe_checkout_livemode and public._amuhon_payment_matches(a.account_id,a.livemode)'),
 ('amuhon_renew_checkout','seq+1,$3,false,3','seq+1,$3,o.stripe_checkout_livemode,3'),
 ('amuhon_renew_checkout','$1,$2,$4,false,$3','$1,$2,$4,o.stripe_checkout_livemode,$3'),
 ('retire_amuhon_preprint','o.stripe_checkout_livemode is not false',$s$not exists(
     select from public.amuhon_payment_environment e where e.livemode=o.stripe_checkout_livemode
     and ((not e.livemode and o.checkout_attempt_seq=0) or exists(
       select from public.amuhon_checkout_attempts a where a.order_id=o.id and a.attempt_id=o.stripe_checkout_attempt_id
         and a.account_id=e.account_id and a.livemode=e.livemode and a.session_id=o.stripe_checkout_session_id)))$s$)
 ) as edits(fn,needle,replacement) loop
  select p.oid::regprocedure into strict f from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=item.fn;
  src:=pg_get_functiondef(f);
  if array_length(string_to_array(src,item.needle),1) is distinct from 2 then raise exception 'Unexpected function: %',f; end if;
  execute replace(src,item.needle,item.replacement);
 end loop;
end $migration$;

-- Historical review rows remain untouched. Disallow the former unbound writer.
drop function public.record_amuhon_payment_review(text,text,text,bigint,boolean);
create function public.record_amuhon_payment_review(p_event text,p_intent text,p_kind text,p_yen bigint,p_live boolean,p_account_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 if not public._amuhon_payment_matches(p_account_id,p_live) then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 select a.* into strict o from public.amuhon_orders a join public.amuhon_preprint_jobs j on j.order_id=a.id
 where a.status='paid' and a.stripe_payment_id=p_intent and a.stripe_checkout_livemode=p_live and a.currency='JPY' for update of a;
 if p_kind not in ('charge.refunded','refund.failed','charge.dispute.created') or p_yen>o.amount_minor or p_yen<=0
    or ((p_live or o.checkout_attempt_seq>0) and not exists(
      select from public.amuhon_checkout_attempts a where a.order_id=o.id and a.intent_id=p_intent
       and a.livemode=p_live and a.account_id=p_account_id and a.state='paid'))
 then raise exception 'PAYMENT_REVIEW_INVALID'; end if;
 insert into public.amuhon_payment_reviews(event_id,order_id,kind,amount_yen) values(p_event,o.id,p_kind,p_yen)
 on conflict(event_id) do nothing;
 if not exists(select from public.amuhon_payment_reviews where event_id=p_event and order_id=o.id and kind=p_kind and amount_yen=p_yen)
 then raise exception 'PAYMENT_EVENT_MISMATCH'; end if;
 return jsonb_build_object('held',true);
end $$;
revoke all on function public.record_amuhon_payment_review(text,text,text,bigint,boolean,text) from public,anon,authenticated;
grant execute on function public.record_amuhon_payment_review(text,text,text,bigint,boolean,text) to service_role;
commit;
