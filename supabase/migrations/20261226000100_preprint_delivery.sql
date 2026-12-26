begin;
-- No changes to historical orders or their render jobs.
alter table public.amuhon_preprint_jobs add column wake_after timestamptz;
create function public.read_amuhon_preprint_sources(p_order_id uuid,p_lease uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select j.sources from public.amuhon_preprint_jobs j join public.amuhon_orders o on o.id=j.order_id
 where j.order_id=p_order_id and j.state='rendering' and j.lease=p_lease and j.until_at>now()
 and o.status='draft' and o.draft_expires_at>now() and o.book_snapshot=j.edition
 and public._amuhon_book_works_rights_approved_v1(j.edition->'works',true);
$$;

-- Throttle browser assisted recovery. A periodic queue drain is still required without a browser.
create function public.request_amuhon_preprint_wake(p_order_id uuid,p_token text)
returns boolean language sql security definer set search_path='' as $$
 update public.amuhon_preprint_jobs j set wake_after=now()+interval '90 seconds'
 from public.amuhon_orders o where j.order_id=p_order_id and o.id=j.order_id and o.upload_token_hash=p_token
 and o.status='draft' and o.draft_expires_at>now() and (j.wake_after is null or j.wake_after<=now())
 and (j.state='queued' or (j.state='rendering' and j.until_at<=now())) returning true;
$$;

create function public.confirm_amuhon_preprint_delivery(p_order_id uuid,p_token text,p_customer jsonb,p_digest text)
returns boolean language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 select * into o from public.amuhon_orders where id=p_order_id and upload_token_hash=p_token for update;
 if not found or o.status not in ('draft','preparing','ready_for_payment') or o.draft_expires_at<=now()
 or jsonb_typeof(p_customer) is distinct from 'object' or p_customer='{}'::jsonb
 or not exists(select from public.amuhon_preprint_jobs where order_id=o.id and request_digest=p_digest)
 or public.amuhon_preprint_status(o.id,p_token)->>'state' is distinct from 'ready'
 or public._amuhon_book_works_rights_approved_v1(o.book_snapshot->'works',true) is not true then return false; end if;
 if o.status<>'draft' then return o.customer=p_customer; end if;
 update public.amuhon_orders set customer=p_customer,status='preparing' where id=o.id;
 return true;
end $$;

-- Once a session has been attempted the server must confirm Stripe expiry first.
create function public.retire_amuhon_preprint(p_order_id uuid,p_token text,p_expired_session text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 select * into o from public.amuhon_orders where id=p_order_id and upload_token_hash=p_token for update;
 if not found or not exists(select from public.amuhon_preprint_jobs where order_id=o.id)
 then return null; end if;
 if o.status='cancelled' then return '{"retired":true}'::jsonb; end if;
 if o.status='paid' then return '{"paid":true}'::jsonb; end if;
 if o.stripe_checkout_attempt_id is not null or o.stripe_checkout_session_id is not null then
   if o.stripe_checkout_livemode is not false or o.stripe_checkout_session_id is null then return null; end if;
   if o.stripe_checkout_session_id is distinct from p_expired_session then
     return jsonb_build_object('session',o.stripe_checkout_session_id);
   end if;
 end if;
 update public.amuhon_orders set status='cancelled' where id=o.id;
 update public.amuhon_preprint_jobs set state='failed',reason='superseded',lease=null,until_at=null
 where order_id=o.id and state<>'ready';
 return '{"retired":true}'::jsonb;
end $$;

create function public.guard_preprint_checkout() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.amuhon_preprint_jobs where order_id=new.id) and (
   old.customer='{}'::jsonb or old.draft_expires_at<=clock_timestamp()
   or public.amuhon_preprint_status(old.id,old.upload_token_hash)->>'state' is distinct from 'ready'
   or public._amuhon_book_works_rights_approved_v1(old.book_snapshot->'works',true) is not true
   or new.amount_minor is distinct from public._amuhon_order_price_for_version_v1(old.body_pdf_page_count,old.pricing_version)
   or new.currency is distinct from 'JPY' or new.shipping_minor is distinct from 0)
 then raise exception 'PREPRINT_NOT_READY'; end if;
 return new;
end $$;
create trigger guard_preprint_checkout before update of status on public.amuhon_orders
 for each row when (new.status='ready_for_payment' and old.status is distinct from new.status)
 execute function public.guard_preprint_checkout();

alter function public._amuhon_order_print_assets_ready_v1(uuid) rename to _amuhon_legacy_print_assets_ready_v1;
create function public._amuhon_order_print_assets_ready_v1(p_order_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 if not exists(select from public.amuhon_preprint_jobs where order_id=p_order_id) then
   return public._amuhon_legacy_print_assets_ready_v1(p_order_id);
 end if;
 select * into strict o from public.amuhon_orders where id=p_order_id;
 return coalesce(o.status='paid' and o.customer<>'{}'::jsonb and o.files_validated_at is not null
   and o.stripe_payment_id is not null and o.stripe_checkout_session_id is not null
   and o.stripe_checkout_livemode is not null and o.currency='JPY' and o.shipping_minor=0
   and o.amount_minor=public._amuhon_order_price_for_version_v1(o.body_pdf_page_count,o.pricing_version)
   and o.body_pdf_size_bytes between 1 and 40000000 and o.cover_png_size_bytes between 1 and 40000000
   and public.amuhon_preprint_status(o.id,o.upload_token_hash)->>'state'='ready'
   and public._amuhon_book_works_rights_approved_v1(o.book_snapshot->'works',true)
   and not exists(select from public.amuhon_payment_reviews where order_id=o.id),false);
end $$;
revoke all on function public._amuhon_order_print_assets_ready_v1(uuid),public.guard_preprint_checkout() from public,anon,authenticated,service_role;

alter function public.get_amuhon_admin_order_production_readiness_v1(uuid) rename to _amuhon_base_readiness_v1;
revoke all on function public._amuhon_base_readiness_v1(uuid) from public,anon,authenticated,service_role;
create function public.get_amuhon_admin_order_production_readiness_v1(p_order_id uuid)
returns jsonb language sql security definer set search_path='' as $$
 select public._amuhon_base_readiness_v1(p_order_id) ||
   coalesce((select jsonb_build_object('generation','preprint','renderState',
     case when state='ready' then 'succeeded' else state end)
   from public.amuhon_preprint_jobs where order_id=p_order_id),'{}'::jsonb);
$$;

do $$ declare f regprocedure;
begin
 foreach f in array array[
 'public.read_amuhon_preprint_sources(uuid,uuid)'::regprocedure,
 'public.request_amuhon_preprint_wake(uuid,text)'::regprocedure,
 'public.confirm_amuhon_preprint_delivery(uuid,text,jsonb,text)'::regprocedure,
 'public.retire_amuhon_preprint(uuid,text,text)'::regprocedure,
 'public.get_amuhon_admin_order_production_readiness_v1(uuid)'::regprocedure] loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
