begin;
-- Match the deployment independently of the new-order switch. Keep the lock
-- through the original authorization, hold and manifest checks.
create function public._amuhon_fulfillment_matches(p_order_id uuid,p_account_id text,p_live boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 perform from public.amuhon_payment_environment where account_id=$2 and livemode=$3 for share;
 if not found then return false; end if;
 select * into o from public.amuhon_orders where id=$1 for update;
 if not found then return false; end if;
 if exists(select from public.amuhon_checkout_attempts a where a.order_id=o.id and
   (a.livemode is distinct from p_live or (a.request_version=2 and p_live)
    or (a.request_version=3 and a.account_id is distinct from p_account_id))) then return false; end if;
 -- Before first Checkout the project binding and a local preprint job are required.
 if o.stripe_checkout_livemode is null then
   return o.status in ('draft','preparing','ready_for_payment') and o.checkout_attempt_seq=0
    and o.stripe_checkout_attempt_id is null and o.stripe_checkout_session_id is null
    and o.stripe_payment_id is null and o.stripe_checkout_started_at is null
    and not exists(select from public.amuhon_checkout_attempts where order_id=o.id)
    and exists(select from public.amuhon_preprint_jobs where order_id=o.id);
 end if;
 if o.stripe_checkout_livemode is distinct from p_live or
    (o.stripe_checkout_session_id is not null and not starts_with(o.stripe_checkout_session_id,
      case when p_live then 'cs_live_' else 'cs_test_' end)) then return false; end if;
 -- Pre-history orders existed in test only.
 if o.checkout_attempt_seq=0 then return not p_live and starts_with(o.stripe_checkout_session_id,'cs_test_'); end if;
 return exists(select from public.amuhon_checkout_attempts a where a.order_id=o.id
    and a.attempt_id=o.stripe_checkout_attempt_id);
end $$;
revoke all on function public._amuhon_fulfillment_matches(uuid,text,boolean) from public,anon,authenticated,service_role;

revoke all on function public.confirm_amuhon_preprint_delivery(uuid,text,jsonb,text) from public,anon,authenticated,service_role;
create function public.confirm_amuhon_preprint_delivery(
 p_order_id uuid,p_token text,p_customer jsonb,p_digest text,p_account_id text,p_live boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if public._amuhon_fulfillment_matches(p_order_id,p_account_id,p_live) is not true then
   return false;
 end if;
 return public.confirm_amuhon_preprint_delivery($1,$2,$3,$4);
end $$;
revoke all on function public.confirm_amuhon_preprint_delivery(uuid,text,jsonb,text,text,boolean) from public,anon,authenticated;
grant execute on function public.confirm_amuhon_preprint_delivery(uuid,text,jsonb,text,text,boolean) to service_role;

revoke all on function public.get_amuhon_admin_order_detail(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_detail(
 p_order_id uuid,p_account_id text,p_live boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public._amuhon_fulfillment_matches(p_order_id,p_account_id,p_live) is not true then
   return null;
 end if;
 return public.get_amuhon_admin_order_detail($1);
end $$;
revoke all on function public.get_amuhon_admin_order_detail(uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_detail(uuid,text,boolean) to service_role;

revoke all on function public.get_amuhon_admin_order_asset(uuid,text) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_asset(
 p_order_id uuid,p_asset_kind text,p_account_id text,p_live boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public._amuhon_fulfillment_matches(p_order_id,p_account_id,p_live) is not true then
   return null;
 end if;
 return public.get_amuhon_admin_order_asset($1,$2);
end $$;
revoke all on function public.get_amuhon_admin_order_asset(uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_asset(uuid,text,text,boolean) to service_role;

revoke all on function public.mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb) from public,anon,authenticated,service_role;
create function public.mark_amuhon_order_printer_submitted_v3(
 p_order_id uuid,p_admin_user_id uuid,p_next_status text,p_printer_order_number text,p_vendor_order_confirmed boolean,p_verified_assets jsonb,p_account_id text,p_live boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if public._amuhon_fulfillment_matches(p_order_id,p_account_id,p_live) is not true then
   raise exception 'FULFILLMENT_ENVIRONMENT_MISMATCH';
 end if;
 return public.mark_amuhon_order_printer_submitted_v3($1,$2,$3,$4,$5,$6);
end $$;
revoke all on function public.mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb,text,boolean) to service_role;
commit;
