begin;
-- Keep the existing payment, hold, rights and readiness checks.
alter function public.get_amuhon_admin_order_asset(uuid,text) rename to _amuhon_ready_asset;
revoke all on function public._amuhon_ready_asset(uuid,text) from public,anon,authenticated,service_role;

create function public.get_amuhon_admin_order_asset(p_order_id uuid,p_asset_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare asset jsonb; bytes integer;
begin
 select case when $2='body_pdf' then body_pdf_size_bytes else cover_png_size_bytes end
 into bytes from public.amuhon_orders where id=$1 for share;
 if bytes is null or bytes not between 1 and 40000000 then return null; end if;
 asset:=public._amuhon_ready_asset($1,$2);
 return asset || jsonb_build_object('size',bytes);
end $$;
revoke all on function public.get_amuhon_admin_order_asset(uuid,text) from public,anon,authenticated;
grant execute on function public.get_amuhon_admin_order_asset(uuid,text) to service_role;

-- Recheck the exact manifests under the fulfillment lock after the server's storage reads.
revoke all on function public.mark_amuhon_order_printer_submitted_v2(uuid,uuid,text,text,boolean)
 from public,anon,authenticated,service_role;
create function public.mark_amuhon_order_printer_submitted_v3(
 p_order_id uuid,p_admin_user_id uuid,p_next_status text,p_printer_order_number text,
 p_vendor_order_confirmed boolean,p_verified_assets jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare pdf jsonb; png jsonb;
begin
 perform from public.amuhon_orders where id=$1 for update;
 if not found then raise exception 'ORDER_NOT_FOUND'; end if;
 if $3 is distinct from 'on_hold' then
   pdf:=public.get_amuhon_admin_order_asset($1,'body_pdf');
   png:=public.get_amuhon_admin_order_asset($1,'cover_png');
   if pdf is null or png is null or $6 is distinct from jsonb_build_object('body_pdf',pdf,'cover_png',png)
   then raise exception 'PRINT_IDENTITY_MISMATCH'; end if;
 end if;
 return public.mark_amuhon_order_printer_submitted_v2($1,$2,$3,$4,$5);
end $$;
revoke all on function public.mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb)
 from public,anon,authenticated;
grant execute on function public.mark_amuhon_order_printer_submitted_v3(uuid,uuid,text,text,boolean,jsonb) to service_role;
commit;
