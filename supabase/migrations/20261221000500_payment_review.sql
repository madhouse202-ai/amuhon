begin;
-- Append-only facts; no refund initiation and no change to the paid order state.
create table public.amuhon_payment_reviews(
 event_id text primary key, order_id uuid not null references public.amuhon_orders(id),
 kind text not null, amount_yen bigint not null check(amount_yen>0),
 recorded_at timestamptz not null default now()
);
alter table public.amuhon_payment_reviews enable row level security;
revoke all on public.amuhon_payment_reviews from public,anon,authenticated,service_role;
create function public.record_amuhon_payment_review(p_event text,p_intent text,p_kind text,p_yen bigint,p_live boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders;
begin
 select a.* into strict o from public.amuhon_orders a join public.amuhon_preprint_jobs j on j.order_id=a.id
 where a.status='paid' and a.stripe_payment_id=p_intent and a.stripe_checkout_livemode=p_live and a.currency='JPY' for update of a;
 if p_kind not in ('charge.refunded','refund.failed','charge.dispute.created') or p_yen>o.amount_minor or p_live is not false then raise exception 'PAYMENT_REVIEW_INVALID'; end if;
 insert into public.amuhon_payment_reviews(event_id,order_id,kind,amount_yen) values(p_event,o.id,p_kind,p_yen)
 on conflict(event_id) do nothing;
 if not exists(select from public.amuhon_payment_reviews where event_id=p_event and order_id=o.id and kind=p_kind and amount_yen=p_yen)
 then raise exception 'PAYMENT_EVENT_MISMATCH'; end if;
 return jsonb_build_object('held',true);
end $$;
revoke all on function public.record_amuhon_payment_review(text,text,text,bigint,boolean) from public,anon,authenticated;
grant execute on function public.record_amuhon_payment_review(text,text,text,bigint,boolean) to service_role;

create function public.guard_amuhon_submission_review() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.printer_submission_status in ('processing','submitted','shipped') and exists(select from public.amuhon_payment_reviews where order_id=new.id)
 then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
 return new;
end $$;
revoke all on function public.guard_amuhon_submission_review() from public,anon,authenticated,service_role;
create trigger amuhon_check_payment_review before update of printer_submission_status on public.amuhon_orders
 for each row when(old.printer_submission_status is distinct from new.printer_submission_status)
 execute function public.guard_amuhon_submission_review();

create function public.amuhon_order_receipt(p_order_id uuid,p_upload_token_hash text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('title',book_snapshot->>'title','createdAt',created_at,
 'orderNumber','AMU-'||to_char(created_at,'YYYYMMDD')||'-'||upper(left(id::text,8)),
 'review',exists(select from public.amuhon_payment_reviews where order_id=id))
 from public.amuhon_orders where id=p_order_id and upload_token_hash=p_upload_token_hash;
$$;
revoke all on function public.amuhon_order_receipt(uuid,text) from public,anon,authenticated;
grant execute on function public.amuhon_order_receipt(uuid,text) to service_role;
commit;
