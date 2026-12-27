begin;

-- Each observation starts before the external read. Never release a hold from this path.
create table public.amuhon_refund_checks (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.amuhon_orders(id),
  case_id uuid references public.amuhon_refund_cases(id),
  account_id text not null,
  livemode boolean not null,
  intent_id text not null check (intent_id ~ '^pi_[A-Za-z0-9]+$'),
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  result text not null default 'reading' check (result in
    ('reading','superseded','unknown','mismatch','pending','failed','partial','full')),
  payment_role text check (payment_role in ('primary','excess')),
  succeeded_yen bigint,
  observations jsonb
);
create unique index amuhon_refund_check_active on public.amuhon_refund_checks(order_id,intent_id)
  where result='reading';

create table public.amuhon_refunds (
  account_id text not null,
  livemode boolean not null,
  refund_id text not null check (refund_id ~ '^re_[A-Za-z0-9]+$'),
  order_id uuid not null references public.amuhon_orders(id),
  attempt_id uuid not null references public.amuhon_checkout_attempts(attempt_id),
  intent_id text not null check (intent_id ~ '^pi_[A-Za-z0-9]+$'),
  charge_id text not null check (charge_id ~ '^ch_[A-Za-z0-9]+$'),
  payment_role text not null check (payment_role in ('primary','excess')),
  currency text not null check (currency='jpy'),
  amount_yen bigint not null check (amount_yen>0),
  status text not null check (status in ('pending','requires_action','succeeded','failed','canceled')),
  created_epoch bigint not null check (created_epoch>0),
  check_id uuid not null references public.amuhon_refund_checks(id),
  primary key(account_id,livemode,refund_id)
);
create index amuhon_refund_intent on public.amuhon_refunds(intent_id);
create index amuhon_refund_charge on public.amuhon_refunds(charge_id);
alter table public.amuhon_refunds enable row level security;
alter table public.amuhon_refund_checks enable row level security;
revoke all on public.amuhon_refunds,public.amuhon_refund_checks from public,anon,authenticated,service_role;

create function public.begin_amuhon_refund_check(p_order_id uuid,p_intent text,p_account_id text,p_live boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; cid uuid; ticket uuid;
begin
 if not public._amuhon_payment_matches(p_account_id,p_live) then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 select * into strict o from public.amuhon_orders where id=p_order_id for update;
 if o.stripe_checkout_livemode is distinct from p_live then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 select id into cid from public.amuhon_refund_cases where order_id=o.id and closed_at is null
   and account_id=p_account_id and livemode=p_live and candidate_intent=p_intent;
 update public.amuhon_orders set checkout_review_hold=true where id=o.id and not checkout_review_hold;
 update public.amuhon_refund_checks set result='superseded',finished_at=clock_timestamp()
   where order_id=o.id and intent_id=p_intent and result='reading';
 insert into public.amuhon_refund_checks(order_id,case_id,account_id,livemode,intent_id)
 values(o.id,cid,p_account_id,p_live,p_intent) returning id into ticket;
 return jsonb_build_object('ticket',ticket);
end $$;

-- p_snapshot is a minimal, validated projection from a trusted server, never a client payload.
create function public.finish_amuhon_refund_check(p_order_id uuid,p_ticket uuid,p_account_id text,p_live boolean,p_snapshot jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 o public.amuhon_orders; c public.amuhon_refund_checks; a public.amuhon_checkout_attempts;
 j public.amuhon_preprint_jobs; role_name text; outcome text:='unknown';
 rows_json jsonb:=p_snapshot->'refunds'; charge text:=p_snapshot->>'charge';
 total bigint; reserved bigint; processing boolean; failed boolean;
begin
 if not public._amuhon_payment_matches(p_account_id,p_live) then raise exception 'PAYMENT_ENVIRONMENT_MISMATCH'; end if;
 select * into strict o from public.amuhon_orders where id=p_order_id for update;
 select * into strict c from public.amuhon_refund_checks where id=p_ticket and order_id=o.id
   and account_id=p_account_id and livemode=p_live for update;
 if c.result<>'reading' then return jsonb_build_object('result','stale','held',true); end if;
 if not o.checkout_review_hold or o.stripe_checkout_livemode is distinct from p_live then
   raise exception 'REFUND_HOLD_REQUIRED';
 end if;
 <<verify>>
 begin
   if p_snapshot is null or o.status<>'paid' or o.stripe_payment_id is null or o.currency<>'JPY'
     or o.checkout_attempt_seq<1 then exit verify; end if;
   select * into j from public.amuhon_preprint_jobs where order_id=o.id;
   if not found or not j.track_checkout or j.request_digest is null then exit verify; end if;
   -- Require an independently recorded canonical paid attempt, even for excess payments.
   if not exists(select from public.amuhon_checkout_attempts t where t.order_id=o.id and t.state='paid'
     and t.request_version=3 and t.seq=o.checkout_attempt_seq and t.attempt_id=o.stripe_checkout_attempt_id
     and t.intent_id=o.stripe_payment_id and t.session_id=o.stripe_checkout_session_id
     and t.account_id=p_account_id and t.livemode=p_live and t.edition_digest=j.request_digest
     and t.pricing_version=o.pricing_version and t.amount_yen=o.amount_minor and t.currency=o.currency)
   then exit verify; end if;
   select * into a from public.amuhon_checkout_attempts where order_id=o.id
     and attempt_id::text=p_snapshot->>'attempt';
   if not found or a.request_version<>3 or a.first_dispatch_at is null or a.account_id is distinct from p_account_id
     or a.livemode<>p_live or a.session_id is null or a.edition_digest<>j.request_digest
     or a.pricing_version<>o.pricing_version or a.amount_yen<>o.amount_minor or a.currency<>o.currency
     or (a.body_hash,a.cover_hash,a.edition_lease) is distinct from (o.body_pdf_sha256,o.cover_png_sha256,j.committed_lease)
   then exit verify; end if;
   if c.intent_id=o.stripe_payment_id then
     if a.attempt_id<>o.stripe_checkout_attempt_id or a.intent_id is distinct from c.intent_id then exit verify; end if;
     role_name:='primary';
   else
     if a.session_id=o.stripe_checkout_session_id or a.state<>'closed'
       or (a.intent_id is not null and a.intent_id<>c.intent_id)
       or not exists(select from public.amuhon_checkout_payment_holds h where h.order_id=o.id
       and h.attempt_id=a.attempt_id and h.session_id=a.session_id and h.intent_id=c.intent_id
       and h.reason='MULTIPLE_PAYMENTS' and h.observed_yen=a.amount_yen)
     then exit verify; end if;
     role_name:='excess';
   end if;
   if exists(select from public.amuhon_checkout_payment_holds h where h.intent_id=c.intent_id
      and (h.order_id,h.attempt_id,h.session_id) is distinct from (o.id,a.attempt_id,a.session_id))
     or exists(select from public.amuhon_checkout_attempts t where t.intent_id=c.intent_id and t.attempt_id<>a.attempt_id)
     or exists(select from public.amuhon_orders x where x.stripe_payment_id=c.intent_id and x.id<>o.id)
   then exit verify; end if;
   outcome:='mismatch';
   if p_snapshot - 'refunds' - 'refunded' - 'charge' is distinct from jsonb_build_object(
     'account',p_account_id,'live',p_live,'order',o.id,'intent',c.intent_id,'session',a.session_id,
     'attempt',a.attempt_id,'edition',a.edition_digest,'price',a.pricing_version,
     'amount',a.amount_yen,'currency','jpy','expires',a.expires_epoch)
     or charge is null or charge !~ '^ch_[A-Za-z0-9]+$' or jsonb_typeof(rows_json) is distinct from 'array'
   then exit verify; end if;
   if jsonb_array_length(rows_json)=0 or jsonb_array_length(rows_json)>1000 then exit verify; end if;

   -- Serialize cross-order charge collisions. Never move a refund to another payment.
   perform pg_advisory_xact_lock(hashtextextended(charge,0));
   if exists(select from public.amuhon_refunds r where (r.charge_id=charge or r.intent_id=c.intent_id)
     and (r.order_id,r.attempt_id,r.intent_id,r.charge_id,r.payment_role)
       is distinct from (o.id,a.attempt_id,c.intent_id,charge,role_name)) then exit verify; end if;
   if exists(select from jsonb_array_elements(rows_json) v where
      v is distinct from jsonb_build_object('id',v->>'id','amount',(v->>'amount')::bigint,
        'created',(v->>'created')::bigint,'status',v->>'status')
      or (v->>'id' ~ '^re_[A-Za-z0-9]+$' and (v->>'amount')::bigint>0 and (v->>'created')::bigint>0
        and v->>'status' in ('pending','requires_action','succeeded','failed','canceled')) is not true)
     or (select count(distinct v->>'id') from jsonb_array_elements(rows_json) v)<>jsonb_array_length(rows_json)
   then exit verify; end if;
   if exists(select from public.amuhon_refunds r where r.intent_id=c.intent_id and not exists(
      select from jsonb_array_elements(rows_json) v where v->>'id'=r.refund_id
      and (v->>'amount')::bigint=r.amount_yen and (v->>'created')::bigint=r.created_epoch
      and not (r.status='succeeded' and v->>'status' in ('pending','requires_action'))
      and (r.status not in ('failed','canceled') or v->>'status'=r.status)))
   then exit verify; end if;
   select coalesce(sum(amount) filter(where status='succeeded'),0),
     coalesce(sum(amount) filter(where status not in ('failed','canceled')),0),
     bool_or(status in ('pending','requires_action')),bool_or(status in ('failed','canceled'))
   into total,reserved,processing,failed from jsonb_to_recordset(rows_json) r(amount bigint,status text);
   if (not processing and not failed and p_snapshot->'refunded' is distinct from to_jsonb(total))
     or reserved>a.amount_yen or exists(select from jsonb_array_elements(rows_json) v where (v->>'amount')::bigint>a.amount_yen)
   then exit verify; end if;
   insert into public.amuhon_refunds(account_id,livemode,refund_id,order_id,attempt_id,intent_id,
     charge_id,payment_role,currency,amount_yen,status,created_epoch,check_id)
   select p_account_id,p_live,r.id,o.id,a.attempt_id,c.intent_id,charge,role_name,'jpy',r.amount,r.status,r.created,c.id
   from jsonb_to_recordset(rows_json) r(id text,amount bigint,status text,created bigint)
   on conflict(account_id,livemode,refund_id) do update set status=excluded.status,check_id=excluded.check_id
     where amuhon_refunds.intent_id=excluded.intent_id and amuhon_refunds.charge_id=excluded.charge_id
       and amuhon_refunds.order_id=excluded.order_id;
   if (select count(*) from public.amuhon_refunds where check_id=c.id)<>jsonb_array_length(rows_json)
   then raise exception 'REFUND_ID_CONFLICT'; end if;
   outcome:=case when failed then 'failed' when processing then 'pending'
     when p_snapshot->'refunded' is distinct from to_jsonb(total) then 'mismatch'
     when total=a.amount_yen then 'full' else 'partial' end;
 exception when data_exception or unique_violation or check_violation or raise_exception then
   outcome:='mismatch';
 end verify;

 update public.amuhon_refund_checks set result=outcome,finished_at=clock_timestamp(),
   payment_role=case when outcome not in ('unknown','mismatch') then role_name end,
   succeeded_yen=case when outcome not in ('unknown','mismatch') then total end,
   observations=case when outcome not in ('unknown','mismatch') then rows_json end where id=c.id;
 return jsonb_build_object('result',outcome,'held',true,
   'role',case when outcome not in ('unknown','mismatch') then role_name end,
   'succeededYen',case when outcome not in ('unknown','mismatch') then total end);
end $$;

revoke all on function public.begin_amuhon_refund_check(uuid,text,text,boolean),
 public.finish_amuhon_refund_check(uuid,uuid,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.begin_amuhon_refund_check(uuid,text,text,boolean),
 public.finish_amuhon_refund_check(uuid,uuid,text,boolean,jsonb) to service_role;
commit;
