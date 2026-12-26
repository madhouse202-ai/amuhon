-- Disposable synthetic orders only.
select fixture(i) from generate_series(1,6) i;
do $$
declare c cases; a public.amuhon_checkout_attempts; proof jsonb; r jsonb; oldid uuid;
 token text:=repeat('a',64); s text; p text; t bigint;
begin
 assert current_setting('server_version_num')::int/10000=17;
 assert not has_function_privilege('service_role','_amuhon_paid_return_core(uuid,text,uuid,text,bigint,bigint,text,text,boolean)','execute');
 assert not has_function_privilege('authenticated','apply_amuhon_stripe_checkout_paid_v2(text,text,uuid,uuid,text,bigint,bigint,text,text,boolean,jsonb)','execute');
 assert not has_table_privilege('anon','amuhon_checkout_payment_holds','select');
 select * into c from cases where n=0;
 r:=get_amuhon_order_payment_reconciliation_v1(c.oid,token);
 assert reconcile_amuhon_stripe_checkout_paid_v1(c.oid,token,c.aid,'cs_test_old',
  (r->>'sessionExpiresAtEpoch')::bigint,1480,'jpy','pi_old',false)->>'state'='paid';
 for c in select * from cases where n>0 order by n loop
   s:='cs_test_current'||c.n; p:='pi_current'||c.n;
   assert dispatch(c.n)->>'state'='create_session';
   if c.n<>2 then assert save_session(c.n,s,null)->>'state'='recorded'; end if;
   select * into strict a from amuhon_checkout_attempts where order_id=c.oid;
   proof:=jsonb_build_object('verified',true,'account',a.account_id,'edition',a.edition_digest,'price',a.pricing_version);
   t:=a.expires_epoch;
   if c.n in (3,4) then
     -- Simulate a retired trial without creating a release/retry API.
     oldid:=gen_random_uuid();
     update amuhon_orders set checkout_attempt_seq=2 where id=c.oid;
     update amuhon_checkout_attempts set seq=2 where attempt_id=c.aid;
     insert into amuhon_checkout_attempts(attempt_id,order_id,seq,account_id,livemode,request_version,
       edition_digest,edition_lease,body_hash,cover_hash,pages,pricing_version,amount_yen,currency,started_at,
       expires_epoch,retry_before,state,first_dispatch_at,session_id)
     values(oldid,c.oid,1,a.account_id,false,3,a.edition_digest,a.edition_lease,a.body_hash,a.cover_hash,
       a.pages,a.pricing_version,1480,'JPY',a.started_at-interval '1 day',t-86400,a.retry_before-interval '1 day',
       'closed',a.first_dispatch_at-interval '1 day','cs_test_past'||c.n);
   end if;
   if c.n=1 then
     assert reconcile_amuhon_stripe_checkout_paid_v1(c.oid,token,c.aid,s,t,1480,'jpy',p,false,proof)->>'state'='paid';
   elsif c.n=4 then
     assert reconcile_amuhon_stripe_checkout_paid_v1(c.oid,token,oldid,'cs_test_past4',t-86400,1480,'jpy','pi_past4',false,proof)->>'state'='review_required';
   elsif c.n=5 then proof:=proof||'{"edition":"wrong"}'::jsonb;
   elsif c.n=6 then proof:=null;
   end if;
   for i in 1..2 loop
     r:=apply_amuhon_stripe_checkout_paid_v2('evt_current'||c.n,'checkout.session.completed',c.oid,c.aid,s,t,1480,'jpy',p,false,proof);
     assert (r->>'state')=(case when c.n>=4 then 'review_required' when c.n=1 or i=2 then 'duplicate' else 'paid' end);
   end loop;
   if c.n=2 then
     assert save_session(2,s,p)->>'state'='paid';
     assert reconcile_amuhon_stripe_checkout_paid_v1(c.oid,token,c.aid,s,t,1480,'jpy',p,false,proof)->>'state'='already_paid';
   elsif c.n=3 then
     r:=get_amuhon_order_payment_reconciliation_v1(c.oid,token,'cs_test_past3');
     assert r->>'historical'='true' and r->>'attemptId'=oldid::text;
     assert apply_amuhon_stripe_checkout_paid_v2('evt_late','checkout.session.completed',c.oid,oldid,'cs_test_past3',
       t-86400,1480,'jpy','pi_past3',false,proof)->>'state'='review_required';
     assert apply_amuhon_stripe_checkout_paid_v2('evt_current3','checkout.session.completed',c.oid,c.aid,
       s,t,1480,'jpy',p,false,proof)->>'state'='duplicate';
   end if;
   assert (select checkout_review_hold=(c.n>=3) and (status='paid')=(c.n<=3)
     and stripe_checkout_session_id=s and stripe_payment_id is not distinct from (case when c.n<=3 then p end)
     from amuhon_orders where id=c.oid);
   if c.n in (3,4) then
     assert exists(select from amuhon_checkout_payment_holds where order_id=c.oid and reason='MULTIPLE_PAYMENTS');
     begin
       perform begin_amuhon_order_checkout_v3(c.oid,token,gen_random_uuid(),false,'acct_fixture');
       raise exception 'unexpected checkout';
     exception when others then assert sqlerrm='CHECKOUT_HISTORY_UNKNOWN'; end;
     begin
       update amuhon_orders set printer_submission_status='processing' where id=c.oid;
       raise exception 'unexpected submission';
     exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
   end if;
 end loop;
 assert (select count(*)=5 from amuhon_checkout_payment_holds);
 assert (select count(*)=3 from amuhon_stripe_webhook_events);
end $$;
