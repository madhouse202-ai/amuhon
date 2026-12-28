begin;
-- Read a single MVCC snapshot. A payment receipt never authorizes fulfillment.
create function public.amuhon_checkout_preflight(
 p_order_id uuid,p_upload_token_hash text,p_account_id text,p_live boolean
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.amuhon_orders; proof jsonb;
begin
 if public._amuhon_payment_matches(p_account_id,p_live) is not true then return null; end if;
 select * into o from public.amuhon_orders where id=$1 and upload_token_hash=$2;
 if not found or o.status not in ('preparing','ready_for_payment','paid') then return null; end if;
 proof:=public.amuhon_preprint_status($1,$2);
 if proof->>'state' is distinct from 'ready' or proof->'deliveryConfirmed' is distinct from 'true'::jsonb
    or (o.stripe_checkout_livemode is not null and o.stripe_checkout_livemode<>p_live)
 then return null; end if;
 if o.status='paid' then
   -- Review/partial refund/dispute may block fulfillment. Check the original
   -- payment itself, without clearing holds or treating it as a new sale.
   if o.stripe_checkout_livemode is distinct from p_live or o.stripe_payment_id is null
      or o.stripe_checkout_session_id is null or not starts_with(o.stripe_checkout_session_id,
         case when p_live then 'cs_live_' else 'cs_test_' end)
      or o.amount_minor is null or o.currency is distinct from 'JPY' or o.shipping_minor is distinct from 0
      or o.amount_minor is distinct from public._amuhon_order_price_for_version_v1(o.body_pdf_page_count,o.pricing_version)
      or not exists(
        select from public.amuhon_preprint_jobs j where j.order_id=o.id and (
          (not j.track_checkout and not p_live and o.checkout_attempt_seq=0
            and not exists(select from public.amuhon_checkout_attempts where order_id=o.id))
          or (j.track_checkout and exists(
            select from public.amuhon_checkout_attempts a where a.order_id=o.id and a.state='paid'
             and a.livemode=p_live and (a.account_id=p_account_id or (not p_live and a.request_version=2))
             and (a.seq,a.attempt_id,a.session_id,a.intent_id,a.edition_digest,a.edition_lease,
                  a.body_hash,a.cover_hash,a.pages,a.amount_yen,a.currency,a.pricing_version)
              is not distinct from
                 (o.checkout_attempt_seq,o.stripe_checkout_attempt_id,o.stripe_checkout_session_id,o.stripe_payment_id,
                  j.request_digest,j.committed_lease,j.body_hash,j.cover_hash,o.body_pdf_page_count,
                  o.amount_minor,o.currency,o.pricing_version)))))
   then return null; end if;
 elsif o.stripe_payment_id is not null then return null;
 end if;
 return proof||jsonb_build_object('orderId',o.id,'paid',o.status='paid','livemode',p_live);
end $$;
revoke all on function public.amuhon_checkout_preflight(uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.amuhon_checkout_preflight(uuid,text,text,boolean) to service_role;
commit;
