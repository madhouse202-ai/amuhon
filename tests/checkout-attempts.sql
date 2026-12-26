-- Disposable PG17 only. The helper builds a verified synthetic edition using real RPCs.
create table cases(n int primary key, oid uuid default gen_random_uuid(), aid uuid default gen_random_uuid());
create function fixture(n int) returns void language plpgsql as $$
declare oid uuid; token text:=repeat('a',64); job jsonb; l uuid; prefix text;
begin
 insert into cases(n) values($1) returning cases.oid into oid;
 perform prepare_amuhon_preprint(oid,gen_random_uuid(),'{}',
   jsonb_build_object('productionLayoutVersion','a6-perfect-binding-2-v2','works',
     jsonb_build_array(jsonb_build_object('id','1','sourceSha256',token))),
   24,repeat(md5(oid::text),2),token,2,
   jsonb_build_array(jsonb_build_object('sha256',token,'gzip','fixture','encoding','utf-8')),token);
 job:=claim_amuhon_preprint(600,1);
 l:=(job->>'leaseId')::uuid;
 prefix:=oid::text||'/'||l::text||'/';
 perform complete_amuhon_preprint(oid,l,prefix||'body.pdf',prefix||'cover.png',24,token,repeat('b',64),10,20);
 assert confirm_amuhon_preprint_delivery(oid,token,'{"test":1}',token);
end $$;
select fixture(0);
do $$
declare c cases; r jsonb;
begin
 select * into c from cases where n=0;
 r:=begin_amuhon_order_checkout_v2(c.oid,repeat('a',64),c.aid,false);
 perform record_amuhon_order_checkout_session_v2(c.oid,repeat('a',64),c.aid,'cs_test_old',
   'https://checkout.stripe.com/old',floor(extract(epoch from now()))::bigint+3600,false);
end $$;
create temp table before_history as select to_jsonb(o) as snapshot from amuhon_orders o;

-- APPLY HISTORY

do $$
declare c cases; r jsonb;
begin
 assert current_setting('server_version_num')::int/10000=17;
 assert not has_table_privilege('service_role','amuhon_checkout_attempts','select');
 assert not has_function_privilege('service_role','_amuhon_begin_checkout_core(uuid,text,uuid,boolean)','execute');
 assert not has_function_privilege('authenticated','claim_amuhon_checkout_dispatch(uuid,text,uuid,boolean,text,text)','execute');
 assert not has_function_privilege('anon','record_amuhon_order_checkout_session_v3(uuid,text,uuid,text,text,bigint,boolean,text,text)','execute');
 assert has_function_privilege('service_role','begin_amuhon_order_checkout_v2(uuid,text,uuid,boolean)','execute');
 select * into c from cases where n=0;
 assert (select to_jsonb(o)-'checkout_attempt_seq'-'checkout_review_hold'=snapshot from amuhon_orders o cross join before_history);
 r:=begin_amuhon_order_checkout_v2(c.oid,repeat('a',64),gen_random_uuid(),false);
 assert r->>'sessionId'='cs_test_old' and not exists(select from amuhon_checkout_attempts);
end $$;
select fixture(i) from generate_series(1,7) i;
create function dispatch(i int) returns jsonb language sql as $$
 select claim_amuhon_checkout_dispatch(oid,repeat('a',64),aid,false,'acct_fixture',repeat('c',64)) from cases where n=i;
$$;
create function save_session(i int,s text,p text) returns jsonb language sql as $$
 select record_amuhon_order_checkout_session_v3(c.oid,repeat('a',64),c.aid,s,
  'https://checkout.stripe.com/fixture',a.expires_epoch,false,'acct_fixture',p)
 from cases c join amuhon_checkout_attempts a on a.order_id=c.oid where c.n=i;
$$;
create table claims(result text);
begin;
insert into claims select dispatch(1)->>'state';
\! psql -X -q -h /tmp -v ON_ERROR_STOP=1 -v VERBOSITY=terse -c "insert into claims select dispatch(1)->>'state'" </dev/null &
do $$
begin
 for i in 1..200 loop
   perform pg_stat_clear_snapshot();
   if exists(select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))) then return; end if;
   perform pg_sleep(0.02);
 end loop;
 raise exception 'no concurrent waiter';
end $$;
commit;
do $$
begin
 for i in 1..200 loop
   exit when (select count(*) from claims)=2;
   perform pg_sleep(0.02);
 end loop;
 assert (select array_agg(result order by result)=array['busy','create_session'] from claims);
end $$;

do $$
declare c cases; a amuhon_checkout_attempts; r jsonb; token text:=repeat('a',64);
begin
 select * into c from cases where n=1;
 select * into strict a from amuhon_checkout_attempts;
 assert a.order_id=c.oid and a.attempt_id=c.aid and a.dispatch_count=1 and a.amount_yen=1480 and a.deletion_hold;
 assert a.idempotency_key='amuhon-order-test-'||c.oid||'-'||c.aid;
 r:=begin_amuhon_order_checkout_v3(c.oid,token,gen_random_uuid(),false,'acct_fixture');
 assert r->>'attemptId'=c.aid::text and r->>'state'='reserved';
 begin
   perform claim_amuhon_checkout_dispatch(c.oid,token,c.aid,false,'acct_fixture',repeat('d',64));
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_PARAMETERS_CHANGED'; end;
 begin
   perform begin_amuhon_order_checkout_v2(c.oid,token,c.aid,false);
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_BINDING_MISMATCH'; end;
 update amuhon_checkout_attempts set dispatch_until=now()-interval '1 second' where order_id=c.oid;
 r:=dispatch(1);
 assert r->>'idempotencyKey'=a.idempotency_key and r->>'generation'='2';
 assert save_session(1,'cs_test_first',null)->>'state'='recorded';
 assert save_session(1,'cs_test_first','pi_first')->>'state'='recorded';
 assert save_session(1,'cs_test_first','pi_first')->>'state'='recorded';
 assert dispatch(1)->>'state'='session_available';
 assert (select status='ready_for_payment' and stripe_payment_id is null from amuhon_orders where id=c.oid);
 assert save_session(1,'cs_test_first','pi_conflict')->>'state'='review_required';
 assert (select intent_id='pi_first' from amuhon_checkout_attempts where order_id=c.oid);
 assert (select checkout_review_hold from amuhon_orders where id=c.oid);
 perform dispatch(2);
 assert save_session(2,'cs_test_first',null)->>'state'='review_required';
 perform dispatch(3);
 assert save_session(3,'cs_test_third','pi_first')->>'state'='review_required';
 assert (select count(*)=3 from amuhon_checkout_conflicts);
 assert (select count(*)=2 from amuhon_checkout_attempts where session_id is null);
 perform dispatch(4);
 update amuhon_checkout_attempts set first_dispatch_at=now()-interval '24 hours',dispatch_until=now()-interval '1 second'
   where order_id=(select oid from cases where n=4);
 assert dispatch(4)->>'state'='review_required';
 select * into c from cases where n=5;
 perform dispatch(5);
 select * into a from amuhon_checkout_attempts where order_id=c.oid;
 r:=apply_amuhon_stripe_checkout_paid_v2('evt_fixture','checkout.session.completed',c.oid,c.aid,
   'cs_test_early',a.expires_epoch,1480,'jpy','pi_early',false);
 assert (select state='paid' and intent_id='pi_early' from amuhon_checkout_attempts where order_id=c.oid);
 assert save_session(5,'cs_test_early',null)->>'state'='paid';
 assert dispatch(5)->>'state'='paid';
 select * into c from cases where n=6;
 r:=begin_amuhon_order_checkout_v2(c.oid,token,c.aid,false);
 assert r->>'state'='create_session';
 perform record_amuhon_order_checkout_session_v2(c.oid,token,c.aid,'cs_test_compat',
   'https://checkout.stripe.com/fixture',floor(extract(epoch from now()))::bigint+3600,false);
 assert (select request_version=2 and deletion_hold and session_id='cs_test_compat' from amuhon_checkout_attempts where order_id=c.oid);
 select * into c from cases where n=7;
 begin
   perform begin_amuhon_order_checkout_v3(c.oid,token,c.aid,false,null);
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_ACCOUNT_REQUIRED'; end;
 begin
   perform begin_amuhon_order_checkout_v3(c.oid,repeat('f',64),c.aid,false,'acct_fixture');
   assert false;
 exception when raise_exception then assert sqlerrm='ORDER_NOT_AUTHORIZED'; end;
 perform set_config('test.stopped','yes',true);
 begin
   perform dispatch(7);
   assert false;
 exception when raise_exception then assert sqlerrm='PREPRINT_NOT_READY'; end;
 perform set_config('test.stopped','no',true);
 assert (select status='preparing' and checkout_attempt_seq=0 from amuhon_orders where id=c.oid);
 r:=begin_amuhon_order_checkout_v3(c.oid,token,c.aid,false,'acct_fixture');
 assert r->>'state'='reserved' and not (r ? 'idempotencyKey');
 begin
   perform save_session(7,'cs_test_unclaimed',null);
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_BINDING_MISMATCH'; end;
 begin
   perform begin_amuhon_order_checkout_v3(c.oid,token,c.aid,false,'acct_other');
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_BINDING_MISMATCH'; end;
 begin
   update amuhon_preprint_jobs set request_digest=repeat('e',64) where order_id=c.oid;
   perform dispatch(7);
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_BINDING_MISMATCH'; end;
 begin
   update amuhon_checkout_attempts set retry_before=now() where order_id=c.oid;
   perform dispatch(7);
   assert false;
 exception when raise_exception then assert sqlerrm='CHECKOUT_SESSION_UNCERTAIN_REVIEW_REQUIRED'; end;
 for i in 1..3 loop
   r:=dispatch(7);
   assert (r->>'generation')::integer=i;
   update amuhon_checkout_attempts set dispatch_until=now()-interval '1 minute' where order_id=c.oid;
 end loop;
 assert dispatch(7)->>'state'='review_required';
 begin
   update amuhon_checkout_attempts set deletion_hold=false where order_id=c.oid;
   assert false;
 exception when check_violation then null; end;
 assert (select count(*)=7 and bool_and(deletion_hold) from amuhon_checkout_attempts);
end $$;
