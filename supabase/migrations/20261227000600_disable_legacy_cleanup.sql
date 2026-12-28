begin;
-- Do not drop dependencies. Even an owner-run schedule or an old client
-- with a cached lease must not claim, purge, release or finalize deletion.

create or replace function public.purge_expired_amuhon_order_drafts()
returns integer language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.purge_expired_amuhon_order_drafts() from public,anon,authenticated,service_role;

create or replace function public.claim_stale_amuhon_order_asset_cleanup(p_cleanup_lease_id uuid,p_limit integer default 50)
returns setof uuid language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.claim_stale_amuhon_order_asset_cleanup(uuid,integer) from public,anon,authenticated,service_role;

create or replace function public.release_stale_amuhon_order_asset_cleanup(p_cleanup_lease_id uuid,p_order_ids uuid[])
returns integer language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.release_stale_amuhon_order_asset_cleanup(uuid,uuid[]) from public,anon,authenticated,service_role;

create or replace function public.claim_amuhon_order_temp_upload_attempt_cleanup(p_attempt_id uuid,p_cleanup_lease_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.claim_amuhon_order_temp_upload_attempt_cleanup(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.claim_expired_amuhon_order_temp_upload_attempts(p_cleanup_lease_id uuid,p_limit integer default 50)
returns table (attempt_id uuid, order_id uuid, body_object_key text, cover_object_key text) language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.claim_expired_amuhon_order_temp_upload_attempts(uuid,integer) from public,anon,authenticated,service_role;

create or replace function public.finish_amuhon_order_temp_upload_cleanup(p_cleanup_lease_id uuid,p_attempt_id uuid,p_deleted boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 raise exception 'AUTOMATIC_DELETION_DISABLED';
end $$;
revoke all on function public.finish_amuhon_order_temp_upload_cleanup(uuid,uuid,boolean) from public,anon,authenticated,service_role;
commit;
