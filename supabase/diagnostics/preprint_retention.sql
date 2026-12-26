-- Operator-only inventory. No locks for update, Stripe calls, claims or deletion grants.
-- Run the entire file in a fresh session with visibility of all referenced rows.
begin transaction isolation level repeatable read read only;
set local row_security = off;
set local time zone 'Asia/Tokyo';
set local statement_timeout = '30s';

with facts as (
  select o.id, o.status, o.files_validated_at, o.upload_lease_expires_at,
    o.printer_submission_status, o.stripe_checkout_expires_at,
    o.stripe_checkout_session_id is not null as has_session,
    o.stripe_checkout_attempt_id is not null or o.stripe_checkout_started_at is not null
      or o.stripe_checkout_url is not null or o.stripe_checkout_expires_at is not null
      or o.stripe_checkout_livemode is not null as has_attempt,
    o.checkout_review_hold,
    o.stripe_payment_id is not null or exists(select from public.amuhon_checkout_attempts a
      where a.order_id=o.id and a.state='paid') or exists(select from public.amuhon_checkout_payment_holds h
      where h.order_id=o.id) as has_payment,
    exists(select from public.amuhon_stripe_webhook_events w where w.order_id=o.id) as has_event,
    exists(select from public.amuhon_stripe_webhook_events w where w.order_id=o.id
      and w.checkout_session_id is distinct from o.stripe_checkout_session_id) as other_session,
    exists(select from public.amuhon_payment_reviews r where r.order_id=o.id) as review,
    (select max(f.created_at) from public.amuhon_order_fulfillment_events f
      where f.order_id=o.id and f.next_status='shipped') as shipped_at,
    exists(select from public.amuhon_order_pdf_render_jobs p
      where p.order_id=o.id and p.state in ('queued','rendering')) as busy,
    j.state as generation, j.order_id is not null as has_source,
    o.body_pdf_storage_path is not null or o.cover_png_storage_path is not null as has_files,
    j.state='ready' and j.committed_lease is not null and j.edition=o.book_snapshot
      and j.body_hash=o.body_pdf_sha256 and j.cover_hash=o.cover_png_sha256
      and o.body_pdf_storage_path=concat(o.id,'/',j.committed_lease,'/body.pdf')
      and o.cover_png_storage_path=concat(o.id,'/',j.committed_lease,'/cover.png') as verified
  from public.amuhon_orders o
  left join public.amuhon_preprint_jobs j on j.order_id=o.id
), orders as (
  select f.*, status='paid' or has_payment or has_event or review or shipped_at is not null
    or printer_submission_status in ('submitted','shipped') as paid_signal
  from facts f
), inventory as (
  select o.*, item.kind, item.attempt, item.started, item.due, item.temp_state, item.validation
  from orders o cross join lateral (
    select k.kind, null::uuid as attempt, base.started,
      case when o.paid_signal then
        ((base.started at time zone 'Asia/Tokyo') + interval '6 months') at time zone 'Asia/Tokyo'
      else base.started + interval '720 hours' end as due,
      null::text as temp_state, null::text as validation
    from (values ('印刷データ'),('固定本文')) k(kind)
    cross join lateral (select case
      when o.status='paid' and o.printer_submission_status='shipped' then o.shipped_at
      when not o.paid_signal and o.verified then o.files_validated_at end as started) base
    where (k.kind='印刷データ' and (o.has_files or o.has_source or o.files_validated_at is not null))
       or (k.kind='固定本文' and o.has_source)
    union all
    -- Lower bound only. No evidence here of the final write or abandonment.
    select '一時アップロード', t.id, null::timestamptz,
      greatest(t.expires_at,o.upload_lease_expires_at,v.updated_at) + interval '24 hours',
      t.state,v.state
    from public.amuhon_order_temp_upload_attempts t
    left join public.amuhon_order_validation_jobs v on v.attempt_id=t.id
    where t.order_id=o.id and t.state<>'cleaned'
  ) item
), report as (
  select i.*, array_remove(array[
    case when checkout_review_hold then '決済試行の運営確認が必要' end,
    case when review then '返金・紛争記録あり' end,
    case when printer_submission_status='on_hold' then '運営保留中' end,
    case when printer_submission_status in ('processing','submitted') then '入稿・発送処理中' end,
    case when busy or generation in ('queued','rendering') or status='preparing'
      or upload_lease_expires_at>now() or validation in ('queued','validating')
      or temp_state='cleaning' then '処理中または回収待ち' end,
    case when status<>'paid' and paid_signal then '入金・発送の兆候と注文状態が不一致' end,
    case when status='paid' and not has_payment then '入金参照欠落' end,
    case when other_session then '別のCheckoutの完了記録あり' end,
    case when status='paid' and (printer_submission_status is distinct from 'shipped'
      or shipped_at is null) then '発送完了日時未確定' end,
    case when has_attempt and not has_session then '決済試行の結果不明' end,
    case when has_session and status<>'paid' then
      case when stripe_checkout_expires_at>now() then 'Checkout有効の可能性'
           else 'Checkout失効未確認' end end,
    case when not has_event and (has_attempt or has_session or has_payment)
      then 'Webhook未確認・遅延の可能性' end,
    case when kind='固定本文' then '端末の下書き参照を否定できない' end,
    case when kind='一時アップロード' then '最終書込・書込不能・不要確定の証跡不足'
         when not has_source then '旧方式・個別確認'
         when verified is not true or files_validated_at is null then '生成版・確定ファイル未確認' end
  ],null) as blockers
  from inventory i
)
select now() as "観測時刻", id as "注文ID", kind as "対象", attempt as "一時試行ID",
  case when status='paid' then '入金済み' when paid_signal then '入金の可能性あり' else '入金状況未確定' end as "保護区分",
  started as "保存起算日時", due as "期限または一時ファイルの最早確認日時",
  case when due is null then '起算点不明'
       when due>now() then '期間内'
       when attempt is not null then '一時ファイル要確認'
       else '期限到達' end as "期限判定",
  case when cardinality(blockers)>0 or due is null then '個別保留'
       when due>now() then '期限待ち'
       when paid_signal then '入金済み・手動審査候補'
       else '入金照合候補' end as "確認区分",
  '保留' as "削除判定",
  blockers || array_remove(array[
    case when status='paid' and kind<>'一時アップロード' then 'β期間・運営者の手動承認必須' end,
    '全決済試行・Stripe入金状態の照合未完了',
    '問い合わせ・返金・紛争の対応終了と競合の最終確認が必要'
  ],null) as "保留理由"
from report
union all
select now(),t.order_id,'一時アップロード',t.id,'入金状況未確定',null,null,'起算点不明',
  '個別保留','保留',array['注文との対応不明']
from public.amuhon_order_temp_upload_attempts t
where t.state<>'cleaned' and not exists(select from public.amuhon_orders o where o.id=t.order_id)
order by 7 nulls last,2,3,4;
rollback;
