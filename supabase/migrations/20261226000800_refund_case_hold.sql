begin;

-- An append-only start record. No refund, release, or rewrite of historical payments.
create table public.amuhon_refund_cases (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.amuhon_orders(id) on delete restrict,
  operation_id uuid not null unique,
  admin_user_id uuid not null,
  reason text not null check (reason in ('duplicate','cancel','production','delivery','unknown')),
  account_id text not null check (account_id ~ '^acct_[A-Za-z0-9]+$'),
  livemode boolean not null,
  candidate_intent text check (candidate_intent ~ '^pi_[A-Za-z0-9]+$'),
  planned_yen bigint check (planned_yen is null or (planned_yen > 0 and candidate_intent is not null)),
  fulfillment_at_start text not null,
  payment_at_start text not null,
  opened_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz check (closed_at >= opened_at)
);
create unique index amuhon_one_open_refund_case on public.amuhon_refund_cases(order_id) where closed_at is null;
alter table public.amuhon_refund_cases enable row level security;
revoke all on public.amuhon_refund_cases from public,anon,authenticated,service_role;

create function public.start_amuhon_refund_hold(
  p_order_id uuid,p_admin_user_id uuid,p_operation_id uuid,p_reason text,
  p_intent text,p_yen bigint,p_account_id text,p_live boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  o public.amuhon_orders;
  c public.amuhon_refund_cases;
begin
  if p_admin_user_id is null or p_operation_id is null or p_reason is null
    or not public._amuhon_payment_matches(p_account_id,p_live)
  then raise exception 'REFUND_HOLD_INVALID'; end if;

  -- Same first lock as fulfillment, payment linking and checkout reservation.
  select * into strict o from public.amuhon_orders where id=p_order_id for update;
  if o.stripe_checkout_livemode is distinct from p_live or o.currency is distinct from 'JPY'
    or (o.status<>'paid' and o.stripe_checkout_attempt_id is null and not o.checkout_review_hold)
    or exists(select from public.amuhon_checkout_attempts a where a.order_id=o.id
      and (a.livemode is distinct from p_live or (a.request_version=3 and a.account_id is distinct from p_account_id)))
  then raise exception 'REFUND_HOLD_INVALID'; end if;

  select * into c from public.amuhon_refund_cases where order_id=o.id and closed_at is null;
  if found then
    if (c.operation_id,c.admin_user_id,c.reason,c.candidate_intent,c.planned_yen,c.account_id,c.livemode)
       is distinct from (p_operation_id,p_admin_user_id,p_reason,p_intent,p_yen,p_account_id,p_live)
       or not o.checkout_review_hold then raise exception 'REFUND_HOLD_CONFLICT'; end if;
  else
    -- Only references already observed for this order. Not proof of payment or authorization to refund.
    if (p_intent is not null and p_intent is distinct from o.stripe_payment_id
      and not exists(select from public.amuhon_checkout_attempts where order_id=o.id and intent_id=p_intent)
      and not exists(select from public.amuhon_checkout_payment_holds where order_id=o.id and intent_id=p_intent))
      or (p_yen is not null and (o.amount_minor is null or p_yen>o.amount_minor))
    then raise exception 'REFUND_TARGET_INVALID'; end if;
    insert into public.amuhon_refund_cases(order_id,operation_id,admin_user_id,reason,
      account_id,livemode,candidate_intent,planned_yen,fulfillment_at_start,payment_at_start)
    values(o.id,p_operation_id,p_admin_user_id,p_reason,p_account_id,p_live,p_intent,p_yen,
      o.printer_submission_status,public._amuhon_payment_state(o)) returning * into c;
    update public.amuhon_orders set checkout_review_hold=true where id=o.id and not checkout_review_hold;
  end if;
  return jsonb_build_object('held',true,'caseId',c.id,'fulfillmentAtStart',c.fulfillment_at_start);
end $$;
revoke all on function public.start_amuhon_refund_hold(uuid,uuid,uuid,text,text,bigint,text,boolean) from public,anon,authenticated;
grant execute on function public.start_amuhon_refund_hold(uuid,uuid,uuid,text,text,bigint,text,boolean) to service_role;

create function public.guard_amuhon_refund_hold() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.checkout_review_hold and not new.checkout_review_hold and exists(
    select from public.amuhon_refund_cases where order_id=old.id and closed_at is null)
  then raise exception 'REFUND_HOLD_ACTIVE'; end if;
  return new;
end $$;
revoke all on function public.guard_amuhon_refund_hold() from public,anon,authenticated,service_role;
create trigger guard_amuhon_refund_hold before update of checkout_review_hold on public.amuhon_orders
 for each row execute function public.guard_amuhon_refund_hold();

-- Expose only the operator-facing summary, never the actor or replay key.
alter function public.get_amuhon_admin_order_detail(uuid) rename to _amuhon_before_refund_detail;
revoke all on function public._amuhon_before_refund_detail(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_detail(p_order_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select public._amuhon_before_refund_detail($1) || jsonb_build_object('refundHold',(
   select jsonb_build_object('reason',reason,'startedAt',opened_at,'fulfillmentAtStart',fulfillment_at_start,
     'intent',candidate_intent,'plannedYen',planned_yen)
   from public.amuhon_refund_cases where order_id=$1 and closed_at is null))
$$;
revoke all on function public.get_amuhon_admin_order_detail(uuid) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_detail(uuid) to service_role;
-- A separate committed processing step makes external work visible to the hold operator.
create function public.guard_amuhon_processing_step() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.printer_submission_status='submitted' and old.printer_submission_status not in ('processing','submitted')
  then raise exception 'FULFILLMENT_PROCESSING_REQUIRED'; end if;
  return new;
end $$;
revoke all on function public.guard_amuhon_processing_step() from public,anon,authenticated,service_role;
create trigger guard_amuhon_processing_step before update of printer_submission_status on public.amuhon_orders
 for each row execute function public.guard_amuhon_processing_step();

-- Serialize the last check before returning a pre-existing or newly recorded URL.
create function public.amuhon_checkout_redirect_allowed(p_order_id uuid,p_upload_token_hash text,p_session_id text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
  select * into o from public.amuhon_orders where id=p_order_id and upload_token_hash=p_upload_token_hash for update;
  return jsonb_build_object('allowed',found and not o.checkout_review_hold
    and o.status='ready_for_payment' and o.stripe_checkout_session_id=p_session_id
    and o.stripe_checkout_expires_at>clock_timestamp()
    and public._amuhon_payment_state(o) in ('pending','unpaid'));
end $$;
revoke all on function public.amuhon_checkout_redirect_allowed(uuid,text,text) from public,anon,authenticated;
grant execute on function public.amuhon_checkout_redirect_allowed(uuid,text,text) to service_role;
commit;
