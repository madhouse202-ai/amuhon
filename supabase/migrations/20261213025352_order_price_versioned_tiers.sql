-- Pin each order to the price schedule that applied when it was created.
-- Existing rows receive legacy-v1; only subsequently created orders use the
-- 2026-12-13 schedule. No stored amount or payment state is rewritten.
begin;

alter table public.amuhon_orders
  add column pricing_version text not null default 'legacy-v1';

alter table public.amuhon_orders
  add constraint amuhon_orders_pricing_version_supported
  check (pricing_version in ('legacy-v1', '20261213-v1'));

alter table public.amuhon_orders
  alter column pricing_version set default '20261213-v1';

comment on column public.amuhon_orders.pricing_version is
  'Immutable server-selected pricing schedule. Existing orders are pinned to legacy-v1; new orders use 20261213-v1.';

create or replace function public._amuhon_order_price_for_version_v1(
  p_page_count integer,
  p_pricing_version text
) returns bigint
language sql
immutable
set search_path = pg_catalog
as $$
  select case
    when p_page_count is null then null
    when p_pricing_version = 'legacy-v1' then case
      when p_page_count between 24 and 100 then 1980
      when p_page_count between 101 and 150 then 2280
      when p_page_count between 151 and 200 then 2580
      when p_page_count between 201 and 250 then 2880
      when p_page_count between 251 and 300 then 3180
      else null
    end
    when p_pricing_version = '20261213-v1' then case
      when p_page_count between 24 and 50 then 1480
      when p_page_count between 51 and 100 then 1980
      when p_page_count between 101 and 150 then 2280
      when p_page_count between 151 and 200 then 2580
      when p_page_count between 201 and 250 then 2880
      when p_page_count between 251 and 300 then 3180
      when p_page_count between 301 and 350 then 3680
      when p_page_count between 351 and 400 then 4180
      when p_page_count between 401 and 450 then 4480
      when p_page_count between 451 and 500 then 4780
      else null
    end
    else null
  end;
$$;
revoke all on function public._amuhon_order_price_for_version_v1(integer, text)
  from public, anon, authenticated, service_role;

create or replace function public.guard_amuhon_order_update()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if old.pricing_version is distinct from new.pricing_version then
    raise exception 'ORDER_PRICING_VERSION_IMMUTABLE';
  end if;
  if old.status <> new.status and not (
    (old.status = 'draft' and new.status in ('preparing', 'cancelled', 'failed')) or
    (old.status = 'preparing' and new.status in ('ready_for_payment', 'cancelled', 'failed')) or
    (old.status = 'ready_for_payment' and new.status in ('paid', 'cancelled')) or
    (old.status = 'failed' and new.status in ('preparing', 'cancelled'))
  ) then
    raise exception 'INVALID_ORDER_STATUS_TRANSITION';
  end if;
  if old.status <> 'draft' and (
    old.customer is distinct from new.customer or
    old.book_snapshot is distinct from new.book_snapshot or
    old.declared_body_pdf_page_count is distinct from new.declared_body_pdf_page_count
  ) then
    raise exception 'CONFIRMED_ORDER_CONTENT_IS_IMMUTABLE';
  end if;
  new.updated_at = now();
  return new;
end;
$$;
revoke all on function public.guard_amuhon_order_update() from public, anon, authenticated, service_role;

-- Patch only the known price CASE fragments in the current RPC definitions.
-- The strict one-match guard makes an unexpected database definition abort this
-- transaction instead of partially deploying a schedule.
create function pg_temp.amuhon_replace_order_function_fragment_v1(
  p_function regprocedure,
  p_pattern text,
  p_replacement text
) returns void
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  source_body text;
  function_ddl text;
  updated_body text;
  updated_ddl text;
  normalized_pattern text;
  occurrence_count integer;
begin
  select target_proc.prosrc, pg_catalog.pg_get_functiondef(target_proc.oid)
    into source_body, function_ddl
  from pg_catalog.pg_proc as target_proc
  where target_proc.oid = p_function::oid;
  if source_body is null or function_ddl is null or p_pattern is null or length(p_pattern) = 0 then
    raise exception 'PRICE_MIGRATION_FUNCTION_NOT_FOUND';
  end if;

  normalized_pattern := pg_catalog.btrim(p_pattern, E' \t\n\r');
  select count(*)::integer into occurrence_count
  from pg_catalog.regexp_matches(source_body, normalized_pattern, 'gi');
  if occurrence_count <> 1 then
    raise exception 'PRICE_MIGRATION_FUNCTION_SHAPE_MISMATCH:%:%', p_function, occurrence_count;
  end if;

  updated_body := pg_catalog.regexp_replace(source_body, normalized_pattern, p_replacement, 'gi');
  updated_ddl := replace(function_ddl, source_body, updated_body);
  if updated_ddl = function_ddl or position(updated_body in updated_ddl) = 0 then
    raise exception 'PRICE_MIGRATION_FUNCTION_REWRITE_FAILED';
  end if;
  execute updated_ddl;
end;
$$;

do $$
declare
  old_price_case constant text := $old_price$
case[[:space:]]+when[[:space:]]+target[.]body_pdf_page_count[[:space:]]+between[[:space:]]+24[[:space:]]+and[[:space:]]+100[[:space:]]+then[[:space:]]+1980[[:space:]]+when[[:space:]]+target[.]body_pdf_page_count[[:space:]]+between[[:space:]]+101[[:space:]]+and[[:space:]]+150[[:space:]]+then[[:space:]]+2280[[:space:]]+when[[:space:]]+target[.]body_pdf_page_count[[:space:]]+between[[:space:]]+151[[:space:]]+and[[:space:]]+200[[:space:]]+then[[:space:]]+2580[[:space:]]+when[[:space:]]+target[.]body_pdf_page_count[[:space:]]+between[[:space:]]+201[[:space:]]+and[[:space:]]+250[[:space:]]+then[[:space:]]+2880[[:space:]]+when[[:space:]]+target[.]body_pdf_page_count[[:space:]]+between[[:space:]]+251[[:space:]]+and[[:space:]]+300[[:space:]]+then[[:space:]]+3180[[:space:]]+else[[:space:]]+null[[:space:]]+end[;]?[[:space:]]*
$old_price$;
  price_expression constant text :=
    'public._amuhon_order_price_for_version_v1(target.body_pdf_page_count, target.pricing_version)';
begin
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.get_amuhon_order_checkout_status(uuid,text)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.record_amuhon_order_checkout_session_v2(uuid,text,uuid,text,text,bigint,boolean)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.apply_amuhon_stripe_checkout_paid_v2(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.get_amuhon_order_payment_reconciliation_v1(uuid,text)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.reconcile_amuhon_stripe_checkout_paid_v1(uuid,text,uuid,text,bigint,bigint,text,text,boolean)'::regprocedure,
    old_price_case, price_expression);
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.claim_amuhon_order_paid_notification_v1(uuid,integer)'::regprocedure,
    old_price_case, price_expression);

  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.get_amuhon_order_checkout_status(uuid,text)'::regprocedure,
    '''quotedAmountYen'', quoted_amount,',
    '''pricingVersion'', target.pricing_version, ''quotedAmountYen'', quoted_amount,');
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)'::regprocedure,
    '''amountYen'', quoted_amount, ''currency'', ''JPY'', ''attemptStartedAt'', attempt_started,',
    '''amountYen'', quoted_amount, ''pricingVersion'', target.pricing_version, ''currency'', ''JPY'', ''attemptStartedAt'', attempt_started,');
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)'::regprocedure,
    '''amountYen'', quoted_amount, ''currency'', ''JPY'', ''sessionId'', target.stripe_checkout_session_id,',
    '''amountYen'', quoted_amount, ''pricingVersion'', target.pricing_version, ''currency'', ''JPY'', ''sessionId'', target.stripe_checkout_session_id,');
  perform pg_temp.amuhon_replace_order_function_fragment_v1(
    'public.begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)'::regprocedure,
    '''amountYen'', quoted_amount, ''currency'', ''JPY'', ''attemptStartedAt'', target.stripe_checkout_started_at,',
    '''amountYen'', quoted_amount, ''pricingVersion'', target.pricing_version, ''currency'', ''JPY'', ''attemptStartedAt'', target.stripe_checkout_started_at,');
end;
$$;

-- CREATE OR REPLACE preserves owners, SECURITY DEFINER, and existing ACLs.
-- Reassert the approved service-role-only grants for the affected RPCs.
revoke all on function public.get_amuhon_order_checkout_status(uuid, text) from public, anon, authenticated;
grant execute on function public.get_amuhon_order_checkout_status(uuid, text) to service_role;
revoke all on function public.begin_amuhon_order_checkout_v2(uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.begin_amuhon_order_checkout_v2(uuid, text, uuid, boolean) to service_role;
revoke all on function public.record_amuhon_order_checkout_session_v2(uuid, text, uuid, text, text, bigint, boolean) from public, anon, authenticated;
grant execute on function public.record_amuhon_order_checkout_session_v2(uuid, text, uuid, text, text, bigint, boolean) to service_role;
revoke all on function public.apply_amuhon_stripe_checkout_paid_v2(text, text, uuid, uuid, text, bigint, bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function public.apply_amuhon_stripe_checkout_paid_v2(text, text, uuid, uuid, text, bigint, bigint, text, text, boolean) to service_role;
revoke all on function public.get_amuhon_order_payment_reconciliation_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.get_amuhon_order_payment_reconciliation_v1(uuid, text) to service_role;
revoke all on function public.reconcile_amuhon_stripe_checkout_paid_v1(uuid, text, uuid, text, bigint, bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function public.reconcile_amuhon_stripe_checkout_paid_v1(uuid, text, uuid, text, bigint, bigint, text, text, boolean) to service_role;
revoke all on function public.claim_amuhon_order_paid_notification_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_amuhon_order_paid_notification_v1(uuid, integer) to service_role;

notify pgrst, 'reload schema';
drop function pg_temp.amuhon_replace_order_function_fragment_v1(regprocedure, text, text);
commit;
