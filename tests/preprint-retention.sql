-- Synthetic fixtures in the disposable PG17 runner only.
create temp table cases(n int primary key, oid uuid default gen_random_uuid(), lease uuid default gen_random_uuid());
insert into cases(n) select generate_series(1,9);
insert into amuhon_orders(id,idempotency_key,status,customer,book_snapshot,body_pdf_page_count,
 body_pdf_storage_path,cover_png_storage_path,body_pdf_sha256,cover_png_sha256,files_validated_at,
 amount_minor,currency,stripe_payment_id,printer_submission_status,stripe_checkout_attempt_id,
 stripe_checkout_session_id,stripe_checkout_expires_at)
select oid,gen_random_uuid(),case when n in (3,4,5) then 'paid' else 'draft' end,'{}','{}',24,
 oid::text||'/'||lease::text||'/body.pdf',oid::text||'/'||lease::text||'/cover.png',
 repeat('a',64),repeat('b',64),now()-case when n=2 then interval '29 days' else interval '30 days' end,
 1480,'JPY',case when n in (3,4,5) then 'fixture' end,
 case when n in (3,4,5) then 'shipped' else 'not_submitted' end,
 case when n in (3,6,7,8) then gen_random_uuid() end,
 case when n in (3,7,8) then 'cs_test_fixture'||n end,
 case when n=7 then now()-interval '1 hour' when n=8 then now()+interval '1 hour' end
from cases;
insert into amuhon_preprint_jobs(order_id,sources,request_digest,edition,state,body_hash,cover_hash,committed_lease)
select oid,'[]',repeat('a',64),'{}',case when n=9 then 'queued' else 'ready' end,
 repeat('a',64),repeat('b',64),lease from cases;
insert into amuhon_order_fulfillment_events(order_id,previous_status,next_status,printer_order_number,admin_user_id,created_at)
select oid,'submitted','shipped','fixture',gen_random_uuid(),'2024-08-31 10:00:00+09' from cases where n in (3,5);
insert into amuhon_payment_reviews(event_id,order_id,kind,amount_yen)
select 'fixture',oid,'charge.dispute.created',1480 from cases where n=5;
insert into amuhon_stripe_webhook_events(event_id,event_type,order_id,checkout_session_id)
select 'evt_fixture'||n,'checkout.session.completed',oid,
  case when n=3 then 'cs_test_fixture3' else 'cs_test_earlier' end from cases where n in (3,7);
insert into amuhon_order_temp_upload_attempts(id,order_id,lease_id,body_object_key,cover_object_key,expires_at)
select gen_random_uuid(),oid,lease,'a'||n,'b'||n,now()-interval '24 hours' from cases where n=1;
\o /dev/null
-- REPORT HERE
\o
do $$
declare r record; seen int:=0;
begin
 assert current_setting('transaction_read_only')='on';
 assert (select count(*)=19 and bool_and("削除判定"='保留') from retention_report);
 assert (select count(*)=9 from retention_report where "対象"='固定本文'
   and '端末の下書き参照を否定できない'=any("保留理由"));
 assert (select "期限判定"='一時ファイル要確認' and "保存起算日時" is null
   from retention_report where "対象"='一時アップロード');
 for r in select * from retention_report join cases on oid="注文ID" where "対象"='印刷データ' loop
   seen:=seen+1;
   case r.n
    when 1 then assert r."期限判定"='期限到達' and r."確認区分"='入金照合候補';
    when 2 then assert r."期限判定"='期間内' and r."確認区分"='期限待ち';
    when 3 then assert r."期限または一時ファイルの最早確認日時"='2025-02-28 10:00:00+09'::timestamptz
      and r."確認区分"='入金済み・手動審査候補' and 'β期間・運営者の手動承認必須'=any(r."保留理由");
    when 4 then assert r."期限判定"='起算点不明' and '発送完了日時未確定'=any(r."保留理由");
    when 5 then assert r."確認区分"='個別保留' and '返金・紛争記録あり'=any(r."保留理由");
    when 6 then assert '決済試行の結果不明'=any(r."保留理由");
    when 7 then assert r."期限判定"='起算点不明' and 'Checkout失効未確認'=any(r."保留理由")
      and '別のCheckoutの完了記録あり'=any(r."保留理由") and r."保護区分"='入金の可能性あり';
    when 8 then assert 'Checkout有効の可能性'=any(r."保留理由")
      and 'Webhook未確認・遅延の可能性'=any(r."保留理由");
    when 9 then assert '処理中または回収待ち'=any(r."保留理由");
   end case;
 end loop;
 assert seen=9;
end $$;
rollback;
