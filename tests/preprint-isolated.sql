-- Disposable database only, with original draft RPC and isolated eligibility fixture.
do $$
declare k uuid:=gen_random_uuid(); oid uuid:=gen_random_uuid(); token text:=repeat('a',64);
 b jsonb:='{"works":[{"id":"1"}]}'; j jsonb; l uuid; prefix text; r jsonb;
begin
 assert not has_function_privilege('anon','public.claim_amuhon_preprint(integer,integer)','execute');
 perform prepare_amuhon_preprint(oid,k,'{}',b,120,token,token,2);
 perform prepare_amuhon_preprint(gen_random_uuid(),k,'{}',b,120,token,token,2);
 assert (select count(*) from amuhon_preprint_jobs)=1;
 assert amuhon_preprint_status(oid,'bad') is null;
 j:=claim_amuhon_preprint(600,1);
 assert (j->>'orderId')::uuid=oid;
 assert claim_amuhon_preprint(600,1) is null;
 l:=(j->>'leaseId')::uuid;
 assert fail_amuhon_preprint(oid,l,'storage_unavailable');
 j:=claim_amuhon_preprint(600,1);
 assert not fail_amuhon_preprint(oid,l,'invalid_render');
 l:=(j->>'leaseId')::uuid;
 prefix:=oid::text||'/'||l::text||'/';
 begin
 perform complete_amuhon_preprint(oid,l,prefix||'body.pdf',null,120,token,token,10,10);
 raise exception 'partial accepted' using errcode='22000';
 exception when raise_exception then assert sqlerrm='INVALID_RENDER'; end;
 assert (select files_validated_at is null from amuhon_orders where id=oid);
 r:=complete_amuhon_preprint(oid,l,prefix||'body.pdf',prefix||'cover.png',120,token,repeat('b',64),10,20);
 assert r->>'state'='succeeded';
 assert amuhon_preprint_status(oid,token)->>'state'='ready';
 update amuhon_orders set status='paid',amount_minor=2280,currency='JPY' where id=oid;
 assert not exists(select from amuhon_order_pdf_render_jobs where order_id=oid);
 assert amuhon_preprint_status(oid,token)->>'state'='ready';
 update amuhon_orders set cover_png_sha256=token where id=oid;
 assert amuhon_preprint_status(oid,token)->>'state'='failed';
end $$;
