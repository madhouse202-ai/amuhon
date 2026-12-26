do $$
declare
 oid uuid; token text:=repeat('a',64);
 b jsonb:=jsonb_build_object('productionLayoutVersion','a6-perfect-binding-2-v2','works',
   jsonb_build_array(jsonb_build_object('id','1','sourceSha256',token)));
 src jsonb:=jsonb_build_array(jsonb_build_object('sha256',token,'gzip','fixture','encoding','utf-8'));
 job jsonb; old_lease uuid; current_lease uuid; prefix text;
begin
 assert not has_function_privilege('anon','public.request_amuhon_preprint_wake(uuid,text)','execute');
 assert has_function_privilege('service_role','public.request_amuhon_preprint_wake(uuid,text)','execute');
 foreach oid in array array[gen_random_uuid(),gen_random_uuid()] loop
   perform prepare_amuhon_preprint(oid,gen_random_uuid(),'{}',b,24,token,token,2,src,token);
   assert request_amuhon_preprint_wake(oid,'wrong') is not true;
   for i in 1..3 loop
     assert request_amuhon_preprint_wake(oid,token);
     assert request_amuhon_preprint_wake(oid,token) is not true;
     update amuhon_preprint_jobs set wake_after=now()-interval '1 second' where order_id=oid;
   end loop;
   assert request_amuhon_preprint_wake(oid,token) is not true;
   -- No browser or successful dispatch. A scheduled worker can still claim.
   job:=claim_amuhon_preprint(1800,1);
   assert job->>'orderId'=oid::text and job->>'attemptCount'='1';
   old_lease:=(job->>'leaseId')::uuid;
   assert claim_amuhon_preprint(1800,2) is null;
   update amuhon_preprint_jobs set until_at=now()-interval '1 second' where order_id=oid;
   job:=claim_amuhon_preprint(1800,1);
   current_lease:=(job->>'leaseId')::uuid;
   assert current_lease<>old_lease and job->>'attemptCount'='2';
   assert read_amuhon_preprint_sources(oid,old_lease) is null;
   assert not fail_amuhon_preprint(oid,old_lease,'worker_unavailable');
   prefix:=oid::text||'/'||old_lease::text||'/';
   begin
     perform complete_amuhon_preprint(oid,old_lease,prefix||'body.pdf',prefix||'cover.png',24,token,token,10,10);
     raise exception 'stale commit accepted' using errcode='22000';
   exception when raise_exception then assert sqlerrm='INVALID_RENDER'; end;
   assert fail_amuhon_preprint(oid,current_lease,'processing_timeout');
   assert (select state='queued' and reason='processing_timeout' from amuhon_preprint_jobs where order_id=oid);
   job:=claim_amuhon_preprint(1800,1);
   assert job->>'attemptCount'='3';
   if (select count(*) from amuhon_preprint_jobs)=1 then
     assert fail_amuhon_preprint(oid,(job->>'leaseId')::uuid,'storage_unavailable');
     assert (select reason='storage_unavailable' from amuhon_preprint_jobs where order_id=oid);
   else
     update amuhon_preprint_jobs set until_at=now()-interval '1 second' where order_id=oid;
   end if;
   assert claim_amuhon_preprint(1800,1) is null;
   assert (select state='failed' and reason is not null and attempts=3 and lease is null
           from amuhon_preprint_jobs where order_id=oid);
 end loop;
end $$;
