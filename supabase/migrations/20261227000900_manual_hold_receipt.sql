begin;
create or replace function public.amuhon_order_receipt(p_order_id uuid,p_upload_token_hash text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('title',book_snapshot->>'title','createdAt',created_at,
 'orderNumber','AMU-'||to_char(created_at,'YYYYMMDD')||'-'||upper(left(id::text,8)),
 'review',checkout_review_hold or exists(select from public.amuhon_payment_reviews where order_id=o.id)
   or exists(select from public.amuhon_checkout_payment_holds where order_id=o.id),
 'fulfillable',status='paid' and printer_submission_status in ('not_submitted','processing','submitted','shipped')
   and public._amuhon_payment_state(o)='paid')
 from public.amuhon_orders o where id=p_order_id and upload_token_hash=p_upload_token_hash;
$$;
commit;
