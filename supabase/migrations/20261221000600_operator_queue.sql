begin;
create table public.amuhon_intake_control(singleton boolean primary key check(singleton), paused boolean not null);
insert into public.amuhon_intake_control values(true,false);
alter table public.amuhon_intake_control enable row level security;
revoke all on public.amuhon_intake_control from public,anon,authenticated,service_role;
create function public.set_amuhon_intake(p_paused boolean) returns boolean language sql security definer set search_path='' as $$
 update public.amuhon_intake_control set paused=p_paused where singleton returning paused;
$$;
create function public.guard_amuhon_intake() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (select paused from public.amuhon_intake_control where singleton for share) is not false then raise exception 'INTAKE_PAUSED'; end if;
 return new;
end $$;
create trigger amuhon_new_preprint_intake before insert on public.amuhon_preprint_jobs for each row execute function public.guard_amuhon_intake();
create function public.amuhon_operator_queue() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('paused',(select paused from public.amuhon_intake_control where singleton),
 'orders',coalesce(jsonb_agg(item || jsonb_build_object(
 'review',(select jsonb_build_object('kind',r.kind,'amount',r.amount_yen) from public.amuhon_payment_reviews r where r.order_id=o.id order by recorded_at desc limit 1),
 'renderFailed',coalesce(j.state='failed',false) or exists(select from public.amuhon_order_pdf_render_jobs p where p.order_id=o.id and p.state='failed'),
 'rightsHold',o.status='paid' and public._amuhon_book_works_rights_approved_v1(o.book_snapshot->'works',true) is not true,
 'notificationIssue',exists(select from public.amuhon_order_paid_notifications n where n.order_id=o.id and n.status in ('needs_review','suppressed'))
 or exists(select from public.amuhon_customer_order_notifications n where n.order_id=o.id and n.status in ('needs_review','suppressed')),
 'checkoutPending',o.status<>'paid' and o.stripe_checkout_attempt_id is not null
 ) order by o.created_at),'[]'::jsonb))
 from jsonb_array_elements(public.get_amuhon_admin_order_list()->'orders') a(item)
 join public.amuhon_orders o on o.id=(item->>'id')::uuid left join public.amuhon_preprint_jobs j on j.order_id=o.id;
$$;
create function public.amuhon_download_identity(p_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('number','AMU-'||to_char(o.created_at,'YYYYMMDD')||'-'||upper(left(o.id::text,8)),
 'edition',coalesce(left(j.committed_lease::text,8),'legacy'),'body',o.body_pdf_sha256,'cover',o.cover_png_sha256)
 from public.amuhon_orders o left join public.amuhon_preprint_jobs j on j.order_id=o.id where o.id=p_id and o.status='paid'
 and not exists(select from public.amuhon_payment_reviews where order_id=o.id)
 and (j.order_id is null or (j.state='ready' and j.body_hash=o.body_pdf_sha256 and j.cover_hash=o.cover_png_sha256 and j.edition=o.book_snapshot));
$$;
revoke all on function public.guard_amuhon_intake(),public.amuhon_operator_queue(),public.set_amuhon_intake(boolean),public.amuhon_download_identity(uuid) from public,anon,authenticated,service_role;
grant execute on function public.amuhon_operator_queue(),public.set_amuhon_intake(boolean),public.amuhon_download_identity(uuid) to service_role;
commit;
