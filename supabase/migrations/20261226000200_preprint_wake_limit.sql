begin;
-- Bound on-demand dispatch even across reloads. Scheduled runs claim directly.
alter table public.amuhon_preprint_jobs add column wake_count integer not null default 0
  check (wake_count between 0 and 3);

create or replace function public.request_amuhon_preprint_wake(p_order_id uuid,p_token text)
returns boolean language sql security definer set search_path='' as $$
 update public.amuhon_preprint_jobs j
 set wake_after=now()+interval '90 seconds', wake_count=j.wake_count+1
 from public.amuhon_orders o where j.order_id=p_order_id and o.id=j.order_id and o.upload_token_hash=p_token
 and o.status='draft' and o.files_validated_at is null and o.draft_expires_at>now()
 and j.wake_count<3 and (j.wake_after is null or j.wake_after<=now())
 and (j.state='queued' or (j.state='rendering' and j.until_at<=now())) returning true;
$$;
commit;
