select fixture(1);
do $$
declare c cases; token text:=repeat('a',64); ctx jsonb; proof jsonb; r jsonb; oldid uuid; a amuhon_checkout_attempts;
begin
 assert current_setting('server_version_num')::int/10000=17;
 assert not has_function_privilege('authenticated','amuhon_renew_checkout(uuid,text,text,uuid,jsonb,jsonb)','execute');
 assert not has_function_privilege('anon','amuhon_resume_context(uuid,text)','execute');
 select * into c from cases where n=1;
 begin
   perform amuhon_resume_context(c.oid,repeat('x',64));
   raise exception 'wrong owner accepted';
 exception when others then assert sqlerrm='ORDER_NOT_AUTHORIZED'; end;
 assert amuhon_resume_context(c.oid,token)->>'state'='ready';
 assert dispatch(1)->>'state'='create_session';
 assert save_session(1,'cs_test_first',null)->>'state'='recorded';
 proof:='[{"session":"cs_test_first","intent":null,"expiredUnpaid":true,"canceledOrAbsent":true}]';
 ctx:=amuhon_resume_context(c.oid,token);
 assert ctx->>'state'='tracked';
 begin
   perform amuhon_renew_checkout(c.oid,token,'acct_fixture',gen_random_uuid(),ctx,proof);
   raise exception 'open session accepted';
 exception when others then assert sqlerrm='CHECKOUT_HISTORY_UNKNOWN'; end;
 -- Advance only the synthetic session clock, retaining all reference checks.
 update amuhon_checkout_attempts set started_at=started_at-interval '2 hours',expires_epoch=expires_epoch-7200,
    retry_before=retry_before-interval '2 hours' where order_id=c.oid returning * into a;
 update amuhon_orders set stripe_checkout_started_at=a.started_at,stripe_checkout_expires_at=to_timestamp(a.expires_epoch) where id=c.oid;
 ctx:=amuhon_resume_context(c.oid,token);
 begin
   perform amuhon_renew_checkout(c.oid,token,'acct_fixture',gen_random_uuid(),ctx,'[]');
   raise exception 'missing proof accepted';
 exception when others then assert sqlerrm='CHECKOUT_HISTORY_UNKNOWN'; end;
 oldid:=c.aid;
 c.aid:=gen_random_uuid();
 r:=amuhon_renew_checkout(c.oid,token,'acct_fixture',c.aid,ctx,proof);
 assert r->>'state'='reserved' and r->>'attemptId'=c.aid::text and r->>'amountYen'='1480';
 assert jsonb_array_length(amuhon_resume_context(c.oid,token)->'history')=2;
 begin
   perform amuhon_renew_checkout(c.oid,token,'acct_fixture',gen_random_uuid(),ctx,proof);
   raise exception 'stale renewal';
 exception when others then assert sqlerrm='CHECKOUT_HISTORY_UNKNOWN'; end;
 r:=apply_amuhon_stripe_checkout_paid_v2('evt_late','checkout.session.completed',c.oid,oldid,'cs_test_first',
   a.expires_epoch,1480,'jpy','pi_late',false,jsonb_build_object('verified',true,'account',a.account_id,
   'edition',a.edition_digest,'price',a.pricing_version));
 assert r->>'state'='review_required';
 assert amuhon_resume_context(c.oid,token)->>'state'='review';
 begin
   perform claim_amuhon_checkout_dispatch(c.oid,token,c.aid,false,'acct_fixture',repeat('c',64));
   raise exception 'sent after payment';
 exception when others then assert sqlerrm='CHECKOUT_HISTORY_UNKNOWN'; end;
end $$;
