-- Only run inside the disposable container.
create role anon; create role authenticated; create role service_role;
create table public.amuhon_orders(id integer, status text, draft_expires_at timestamptz);
insert into public.amuhon_orders values(1,'draft',now()-interval '1 year'),(2,'paid',now());
set check_function_bodies=off;
-- original 20261017000100 purge_expired_amuhon_order_drafts
grant execute on function public.purge_expired_amuhon_order_drafts() to service_role;
-- original 20261020000100 claim_stale_amuhon_order_asset_cleanup
grant execute on function public.claim_stale_amuhon_order_asset_cleanup(uuid,integer) to service_role;
-- original 20261020000100 release_stale_amuhon_order_asset_cleanup
grant execute on function public.release_stale_amuhon_order_asset_cleanup(uuid,uuid[]) to service_role;
-- original 20261022000100 claim_amuhon_order_temp_upload_attempt_cleanup
grant execute on function public.claim_amuhon_order_temp_upload_attempt_cleanup(uuid,uuid) to service_role;
-- original 20261022000100 claim_expired_amuhon_order_temp_upload_attempts
grant execute on function public.claim_expired_amuhon_order_temp_upload_attempts(uuid,integer) to service_role;
-- original 20261020000300 finish_amuhon_order_temp_upload_cleanup
grant execute on function public.finish_amuhon_order_temp_upload_cleanup(uuid,uuid,boolean) to service_role;
set check_function_bodies=on;
-- apply block
do $$
begin
 if has_function_privilege('service_role','public.purge_expired_amuhon_order_drafts()','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.purge_expired_amuhon_order_drafts();
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if has_function_privilege('service_role','public.claim_stale_amuhon_order_asset_cleanup(uuid,integer)','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.claim_stale_amuhon_order_asset_cleanup(null::uuid,null::integer);
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if has_function_privilege('service_role','public.release_stale_amuhon_order_asset_cleanup(uuid,uuid[])','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.release_stale_amuhon_order_asset_cleanup(null::uuid,null::uuid[]);
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if has_function_privilege('service_role','public.claim_amuhon_order_temp_upload_attempt_cleanup(uuid,uuid)','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.claim_amuhon_order_temp_upload_attempt_cleanup(null::uuid,null::uuid);
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if has_function_privilege('service_role','public.claim_expired_amuhon_order_temp_upload_attempts(uuid,integer)','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.claim_expired_amuhon_order_temp_upload_attempts(null::uuid,null::integer);
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if has_function_privilege('service_role','public.finish_amuhon_order_temp_upload_cleanup(uuid,uuid,boolean)','execute') then raise exception 'legacy permission'; end if;
 begin
  perform * from public.finish_amuhon_order_temp_upload_cleanup(null::uuid,null::uuid,null::boolean);
  raise exception 'legacy call succeeded';
 exception when raise_exception then
  if sqlerrm <> 'AUTOMATIC_DELETION_DISABLED' then raise; end if;
 end;
 if (select count(*) from public.amuhon_orders)<>2 then raise exception 'data lost'; end if;
end $$;
