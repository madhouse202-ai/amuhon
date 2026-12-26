-- Synthetic PG17. No Stripe calls, real orders or cloud resources.
select fixture(i) from generate_series(1,7) i;
do $$
declare c cases; a public.amuhon_checkout_attempts; proof jsonb; r jsonb; s text; p text; expected text;
begin
 assert current_setting('server_version_num')::int/10000=17;
 foreach s in array array['anon','authenticated'] loop
   assert not has_function_privilege(s,'amuhon_admin_payment_list(text,integer)','execute');
   assert not has_function_privilege(s,'get_amuhon_admin_order_detail(uuid)','execute');
   assert not has_function_privilege(s,'_amuhon_payment_state(amuhon_orders)','execute');
 end loop;
 assert has_function_privilege('service_role','amuhon_admin_payment_list(text,integer)','execute');
 assert not has_function_privilege('service_role','_amuhon_admin_detail_core(uuid)','execute');
 for c in select * from cases where n>0 order by n loop
   s:='cs_test_current'||c.n; p:='pi_current'||c.n;
   assert dispatch(c.n)->>'state'='create_session';
   assert save_session(c.n,s,null)->>'state'='recorded';
   select * into strict a from amuhon_checkout_attempts where order_id=c.oid;
   proof:=jsonb_build_object('verified',true,'account',a.account_id,'edition',a.edition_digest,'price',a.pricing_version);
   if c.n in (1,2,3,4) then
     r:=apply_amuhon_stripe_checkout_paid_v2('evt_first'||c.n,'checkout.session.completed',c.oid,c.aid,s,
       a.expires_epoch,case when c.n=4 then 999 else 1480 end,'jpy',p,false,proof);
     if c.n<>4 then assert r->>'state'='paid'; end if;
   end if;
   case c.n
     when 1 then
       expected:='paid';
       assert get_amuhon_admin_order_asset(c.oid,'body_pdf') is not null;
       assert get_amuhon_admin_order_asset(c.oid,'cover_png') is not null;
       update amuhon_orders set printer_submission_status='processing' where id=c.oid;
     when 2 then
       expected:='multiple';
       assert apply_amuhon_stripe_checkout_paid_v2('evt_second','checkout.session.completed',c.oid,c.aid,s,
         a.expires_epoch,1480,'jpy','pi_second',false,proof)->>'state'='review_required';
     when 3 then
       expected:='review';
       perform record_amuhon_payment_review('evt_dispute',p,'charge.dispute.created',1480,false);
     when 4 then expected:='mismatch';
     when 5 then
       expected:='unknown';
       update amuhon_orders set checkout_attempt_seq=2 where id=c.oid;
     when 6 then expected:='pending';
     when 7 then
       expected:='review';
       update amuhon_checkout_attempts set state='closed' where attempt_id=c.aid;
       assert apply_amuhon_stripe_checkout_paid_v2('evt_late','checkout.session.completed',c.oid,c.aid,s,
         a.expires_epoch,1480,'jpy',p,false,proof)->>'state'='review_required';
   end case;
   r:=get_amuhon_admin_order_detail(c.oid);
   assert r->>'paymentState'=expected and (r->>'canDownloadAssets')::boolean=(c.n=1);
   assert r->'paymentHistory' @> jsonb_build_array(jsonb_build_object('session',s,'amount',1480,'attempt',c.aid));
   assert (r->'paymentHistory')::text !~ 'https|upload_token|secret|idempotency';
   if c.n=4 then assert r->'paymentHistory' @> '[{"kind":"REFERENCE_MISMATCH","amount":999}]'; end if;
   if c.n=7 then assert r->'paymentHistory' @> '[{"kind":"LATE_PAYMENT","event":"evt_late"}]'; end if;
   assert amuhon_admin_payment_list(expected,0)->'orders' @> jsonb_build_array(jsonb_build_object('id',c.oid));
   if c.n not in (1,6) then
     assert get_amuhon_admin_order_asset(c.oid,'body_pdf') is null;
     foreach p in array array['submitted','shipped'] loop
       begin
         update amuhon_orders set printer_submission_status=p where id=c.oid;
         raise exception 'unsafe submission';
       exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
     end loop;
     begin
       perform begin_amuhon_order_checkout_v3(c.oid,repeat('a',64),gen_random_uuid(),false,'acct_fixture');
       raise exception 'unsafe checkout';
     exception when others then assert sqlerrm='PAYMENT_REVIEW_REQUIRED'; end;
   end if;
 end loop;
 r:=amuhon_admin_payment_list('attention',0);
 assert r->>'total'='5' and r->>'attention'='5' and r::text !~ 'cs_test|pi_current|evt_|customer';
 assert jsonb_array_length(amuhon_admin_payment_list('attention',5)->'orders')=0;
end $$;
