-- Disposable database only. Rights fixture simulates the shared gate.
do $$
declare k uuid; oid uuid; token text:=repeat('a',64);
 b jsonb:=jsonb_build_object('productionLayoutVersion','a6-perfect-binding-2-v2','works',
   jsonb_build_array(jsonb_build_object('id','1','sourceSha256',token)));
 src jsonb:=jsonb_build_array(jsonb_build_object('sha256',token,'gzip','fixture','encoding','utf-8'));
 j jsonb; l uuid; prefix text; r jsonb; pages int; price int; legacy uuid;
begin
 assert not has_function_privilege('anon','public.claim_amuhon_preprint(integer,integer)','execute');
 assert not has_function_privilege('authenticated','public.read_amuhon_preprint_sources(uuid,uuid)','execute');
 assert not has_function_privilege('authenticated','public.get_amuhon_admin_order_asset(uuid,text)','execute');
 foreach pages in array array[24,168,500] loop
 k:=gen_random_uuid(); oid:=gen_random_uuid();
 price:=case pages when 24 then 1480 when 168 then 2580 else 4780 end;
 perform prepare_amuhon_preprint(oid,k,'{}',b,pages,token,token,2,src,token);
 r:=prepare_amuhon_preprint(gen_random_uuid(),k,'{}',b,pages,token,token,2,src,token);
 assert r->>'id'=oid::text and r->>'created'='false';
 assert amuhon_preprint_status(oid,'bad') is null;
 assert request_amuhon_preprint_wake(oid,token);
 assert request_amuhon_preprint_wake(oid,token) is not true;
 j:=claim_amuhon_preprint(600,1);
 assert (j->>'orderId')::uuid=oid;
 assert claim_amuhon_preprint(600,1) is null;
 l:=(j->>'leaseId')::uuid;
 assert read_amuhon_preprint_sources(oid,l)=src;
 assert fail_amuhon_preprint(oid,l,'storage_unavailable');
 j:=claim_amuhon_preprint(600,1);
 assert read_amuhon_preprint_sources(oid,l) is null;
 assert not fail_amuhon_preprint(oid,l,'invalid_render');
 l:=(j->>'leaseId')::uuid;
 prefix:=oid::text||'/'||l::text||'/';
 begin
 perform complete_amuhon_preprint(oid,l,prefix||'body.pdf',null,pages,token,token,10,10);
 raise exception 'partial accepted' using errcode='22000';
 exception when raise_exception then assert sqlerrm='INVALID_RENDER'; end;
 assert not confirm_amuhon_preprint_delivery(oid,token,'{"test":1}',token);
 assert (select files_validated_at is null from amuhon_orders where id=oid);
 r:=complete_amuhon_preprint(oid,l,prefix||'body.pdf',prefix||'cover.png',pages,token,repeat('b',64),10,20);
 assert r->>'state'='succeeded';
 assert amuhon_preprint_status(oid,token)->>'state'='ready';
 assert not confirm_amuhon_preprint_delivery(oid,token,'{"test":1}','wrong');
 assert confirm_amuhon_preprint_delivery(oid,token,'{"test":1}',token);
 assert not confirm_amuhon_preprint_delivery(oid,token,'{"test":2}',token);
 assert get_amuhon_admin_order_asset(oid,'body_pdf') is null;
 begin
 update amuhon_orders set status='ready_for_payment',amount_minor=1,currency='JPY',shipping_minor=0 where id=oid;
 raise exception 'price accepted' using errcode='22000';
 exception when raise_exception then assert sqlerrm='PREPRINT_NOT_READY'; end;
 update amuhon_orders set status='ready_for_payment',amount_minor=price,currency='JPY',shipping_minor=0,
  stripe_checkout_attempt_id=gen_random_uuid(),stripe_checkout_session_id='fixture',stripe_checkout_livemode=false where id=oid;
 assert retire_amuhon_preprint(oid,token,null)->>'session'='fixture';
 update amuhon_orders set status='paid',stripe_payment_id='fixture' where id=oid;
 assert not exists(select from amuhon_order_pdf_render_jobs where order_id=oid);
 assert get_amuhon_admin_order_asset(oid,'body_pdf')->>'sha256'=token;
 assert get_amuhon_admin_order_asset(oid,'cover_png')->>'sha256'=repeat('b',64);
 r:=get_amuhon_admin_order_production_readiness_v1(oid);
 assert r->>'assetsReady'='true' and r->>'renderState'='succeeded' and (r->>'spineWidthMm')::numeric=pages*0.06+0.5;
 perform set_config('test.stopped','yes',true);
 assert get_amuhon_admin_order_asset(oid,'body_pdf') is null;
 perform set_config('test.stopped','no',true);
 update amuhon_orders set cover_png_sha256=token where id=oid;
 assert amuhon_preprint_status(oid,token)->>'state'='failed';
 assert get_amuhon_admin_order_asset(oid,'body_pdf') is null;
 end loop;
 legacy:=gen_random_uuid();
 perform create_amuhon_order_draft_with_upload_token(legacy,gen_random_uuid(),'{}',b,24,token,token,2);
 update amuhon_orders set status='preparing',body_pdf_page_count=24,files_validated_at=now(),
 body_pdf_storage_path=legacy::text||'/body.pdf',cover_png_storage_path=legacy::text||'/cover.png',
 body_pdf_sha256=token,cover_png_sha256=token,body_pdf_size_bytes=10,cover_png_size_bytes=20 where id=legacy;
 update amuhon_orders set status='ready_for_payment',amount_minor=1480,currency='JPY' where id=legacy;
 update amuhon_orders set status='paid' where id=legacy;
 assert get_amuhon_admin_order_asset(legacy,'body_pdf') is null;
 update amuhon_order_pdf_render_jobs set state='succeeded' where order_id=legacy;
 assert get_amuhon_admin_order_asset(legacy,'body_pdf') is not null;
 oid:=gen_random_uuid();
 perform prepare_amuhon_preprint(oid,gen_random_uuid(),'{}',b,24,token,token,2,src,token);
 assert retire_amuhon_preprint(oid,token,null)->>'retired'='true';
 assert claim_amuhon_preprint(600,1) is null;
 perform set_config('test.stopped','yes',true);
 begin
 perform prepare_amuhon_preprint(gen_random_uuid(),gen_random_uuid(),'{}',b,24,token,token,2,src,token);
 raise exception 'stop bypass' using errcode='22000';
 exception when raise_exception then assert sqlerrm='EDITION_INVALID'; end;
end $$;
