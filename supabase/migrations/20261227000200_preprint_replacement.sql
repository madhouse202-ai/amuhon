begin;
-- A cancellation receipt is also a single reservation for the next edition.
alter table public.amuhon_preprint_jobs
 add column replacement_key uuid unique,
 add column replacement_digest text check(replacement_digest ~ '^[a-f0-9]{64}$'),
 add column retirement_proof jsonb,
 add constraint complete_retirement check(num_nonnulls(replacement_key,replacement_digest,retirement_proof) in (0,3));

-- Same lock order as checkout renewal. Never hold these locks across Stripe I/O.
create function public._amuhon_lock_retirement(oid uuid,token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; j public.amuhon_preprint_jobs; attempts jsonb;
begin
 select * into o from public.amuhon_orders where id=oid and upload_token_hash=token for update;
 if not found then return null; end if;
 select * into j from public.amuhon_preprint_jobs where order_id=oid for update;
 if not found or not j.track_checkout then return null; end if;
 perform 1 from public.amuhon_checkout_attempts where order_id=oid order by seq for update;
 if o.checkout_review_hold or o.stripe_payment_id is not null
   or exists(select from public.amuhon_stripe_webhook_events where order_id=oid)
   or exists(select from public.amuhon_payment_reviews where order_id=oid)
   or exists(select from public.amuhon_refund_cases where order_id=oid and closed_at is null)
   or exists(select from public.amuhon_checkout_payment_holds where order_id=oid)
   or exists(select from public.amuhon_checkout_conflicts join public.amuhon_checkout_attempts using(attempt_id)
             where order_id=oid)
 then return null; end if;
 select coalesce(jsonb_agg(to_jsonb(a) order by seq),'[]') into attempts
 from public.amuhon_checkout_attempts a where order_id=oid;
 if jsonb_array_length(attempts)<>o.checkout_attempt_seq or
    (o.checkout_attempt_seq=0 and num_nonnulls(o.stripe_checkout_attempt_id,o.stripe_checkout_session_id,
      o.stripe_checkout_started_at,o.stripe_checkout_url,o.stripe_checkout_expires_at,o.stripe_checkout_livemode)>0)
    or exists(select from public.amuhon_checkout_attempts a where a.order_id=oid
      and not public._amuhon_payment_matches(a.account_id,a.livemode))
 then return null; end if;
 return jsonb_build_object('attempts',attempts,'digest',j.request_digest,'session',o.stripe_checkout_session_id,
   'attempt',o.stripe_checkout_attempt_id,'live',o.stripe_checkout_livemode,'price',o.pricing_version,
   'amount',o.amount_minor,'edition',j.committed_lease,'body',o.body_pdf_sha256,'cover',o.cover_png_sha256);
end $$;
revoke all on function public._amuhon_lock_retirement(uuid,text) from public,anon,authenticated,service_role;

drop function public.retire_amuhon_preprint(uuid,text,text);
create function public.retire_amuhon_preprint(p_order_id uuid,p_token text,p_next_digest text,
 p_snapshot jsonb,p_expired jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.amuhon_orders; j public.amuhon_preprint_jobs; a public.amuhon_checkout_attempts;
 locked jsonb; ctx jsonb; proof jsonb; k uuid:=gen_random_uuid();
begin
 locked:=public._amuhon_lock_retirement($1,$2);
 if locked is null or coalesce($3,'') !~ '^[a-f0-9]{64}$' then return null; end if;
 select * into strict o from public.amuhon_orders where id=$1;
 select * into strict j from public.amuhon_preprint_jobs where order_id=$1;
 if o.status='cancelled' then
   if j.replacement_digest=$3 and j.retirement_proof->'locked'=locked then
     return jsonb_build_object('retired',true,'replacementKey',j.replacement_key);
   end if;
   return null;
 end if;
 if o.status not in ('draft','preparing','ready_for_payment') or j.replacement_key is not null then return null; end if;
 if o.checkout_attempt_seq>0 then
   ctx:=public.amuhon_resume_context($1,$2);
   if ctx->>'state' is distinct from 'tracked' then return null; end if;
   if p_snapshot is null then return jsonb_build_object('context',ctx); end if;
   if ctx is distinct from p_snapshot or jsonb_array_length(p_expired) is distinct from o.checkout_attempt_seq
     then return null; end if;
   for a in select * from public.amuhon_checkout_attempts where order_id=$1 order by seq loop
     proof:=p_expired->(a.seq-1);
     if a.session_id is null or proof is distinct from jsonb_build_object(
       'session',a.session_id,'expiredUnpaid',true,'intent',proof->>'intent','canceledOrAbsent',true)
       or (a.intent_id is not null and a.intent_id is distinct from proof->>'intent')
       or (proof->>'intent') !~ '^pi_[A-Za-z0-9]+$'
     then return null; end if;
   end loop;
 elsif p_snapshot is not null or p_expired is not null then return null;
 end if;
 update public.amuhon_orders set status='cancelled' where id=$1;
 update public.amuhon_preprint_jobs set replacement_key=k,replacement_digest=$3,
   retirement_proof=jsonb_build_object('locked',locked,'expired',p_expired,'at',clock_timestamp()),
   state=case when state='ready' then state else 'failed' end,
   reason=case when state='ready' then reason else 'superseded' end,lease=null,until_at=null
 where order_id=$1;
 return jsonb_build_object('retired',true,'replacementKey',k);
end $$;
revoke all on function public.retire_amuhon_preprint(uuid,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.retire_amuhon_preprint(uuid,text,text,jsonb,jsonb) to service_role;

-- Only authenticated status reads can recover a lost retirement response.
alter function public.amuhon_preprint_status(uuid,text) rename to _amuhon_original_preprint_status;
revoke all on function public._amuhon_original_preprint_status(uuid,text) from public,anon,authenticated,service_role;
create function public.amuhon_preprint_status(p_order_id uuid,p_upload_token_hash text)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce((select jsonb_build_object('state','retired','replacementDigest',j.replacement_digest,
    'replacementKey',j.replacement_key) from public.amuhon_orders o join public.amuhon_preprint_jobs j on j.order_id=o.id
    where o.id=$1 and o.upload_token_hash=$2 and o.status='cancelled' and j.replacement_key is not null),
   public._amuhon_original_preprint_status($1,$2));
$$;
revoke all on function public.amuhon_preprint_status(uuid,text) from public,anon,authenticated;
grant execute on function public.amuhon_preprint_status(uuid,text) to service_role;

alter function public.prepare_amuhon_preprint(uuid,uuid,jsonb,jsonb,integer,text,text,integer,jsonb,text)
 rename to _amuhon_prepare_edition;
revoke all on function public._amuhon_prepare_edition(uuid,uuid,jsonb,jsonb,integer,text,text,integer,jsonb,text)
 from public,anon,authenticated,service_role;
create function public.prepare_amuhon_preprint(p_order_id uuid,p_idempotency_key uuid,p_customer jsonb,p_book_snapshot jsonb,
 p_declared_body_pdf_page_count integer,p_rate_limit_key_hash text,p_upload_token_hash text,p_draft_retention_days integer,
 p_sources jsonb,p_request_digest text,p_previous_id uuid default null,p_previous_token text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare locked jsonb;
begin
 if p_previous_id is not null then
   locked:=public._amuhon_lock_retirement(p_previous_id,p_previous_token);
   if locked is null or not exists(select from public.amuhon_orders o join public.amuhon_preprint_jobs j on j.order_id=o.id
      where o.id=p_previous_id and o.status='cancelled' and j.replacement_key=p_idempotency_key
        and j.replacement_digest=p_request_digest and j.retirement_proof->'locked'=locked)
   then raise exception 'RETIREMENT_UNVERIFIED'; end if;
 elsif exists(select from public.amuhon_preprint_jobs where replacement_key=p_idempotency_key)
 then raise exception 'RETIREMENT_UNVERIFIED'; end if;
 return public._amuhon_prepare_edition($1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
end $$;
revoke all on function public.prepare_amuhon_preprint(uuid,uuid,jsonb,jsonb,integer,text,text,integer,jsonb,text,uuid,text)
 from public,anon,authenticated;
grant execute on function public.prepare_amuhon_preprint(uuid,uuid,jsonb,jsonb,integer,text,text,integer,jsonb,text,uuid,text)
 to service_role;
notify pgrst,'reload schema';
commit;
