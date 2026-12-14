-- Synthetic-flow SQL test. Run with `supabase test db --local` only.
-- All rows are synthetic and the transaction is rolled back.
begin;
do $synthetic_flow_test$
declare
  test_order_id uuid := gen_random_uuid();
  test_idempotency_key uuid := gen_random_uuid();
  event_id text := 'evt_synthetic' || replace(gen_random_uuid()::text, '-', '');
  payment_intent_id text := 'pi_synthetic' || replace(gen_random_uuid()::text, '-', '');
  first_result jsonb;
  duplicate_result jsonb;
  captured boolean;
  rejected boolean := false;
begin
  if to_regclass('public.amuhon_private_synthetic_order_flow_tests') is null or
     to_regprocedure('public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid,text,text,text,bigint,boolean)') is null or
     to_regprocedure('public.mark_private_synthetic_notice_capture_v1(uuid,text)') is null then
    raise exception '[SCHEMA] synthetic order flow migration is missing';
  end if;

  if has_table_privilege('anon', 'public.amuhon_private_synthetic_order_flow_tests', 'select') or
     has_table_privilege('authenticated', 'public.amuhon_private_synthetic_order_flow_tests', 'select') or
     has_table_privilege('anon', 'public.amuhon_private_synthetic_order_flow_tests', 'insert') or
     has_table_privilege('authenticated', 'public.amuhon_private_synthetic_order_flow_tests', 'insert') or
     has_table_privilege('service_role', 'public.amuhon_private_synthetic_order_flow_tests', 'delete') then
    raise exception '[PRIVILEGE] synthetic ledger is not least-privilege';
  end if;
  if has_function_privilege('anon', 'public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid,text,text,text,bigint,boolean)', 'execute') or
     has_function_privilege('authenticated', 'public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid,text,text,text,bigint,boolean)', 'execute') or
     not has_function_privilege('service_role', 'public.apply_amuhon_private_synthetic_order_test_payment_v1(uuid,text,text,text,bigint,boolean)', 'execute') then
    raise exception '[PRIVILEGE] synthetic payment RPC execute grants are invalid';
  end if;

  insert into public.amuhon_private_synthetic_order_flow_tests (
    order_id, idempotency_key, status, fixture_version, book_title, editor_label,
    work_ids, work_snapshot, body_pdf_page_count, cover_color, pricing_version,
    amount_yen, files_ready_at
  ) values (
    test_order_id, test_idempotency_key, 'files_ready', 'synthetic-work-set-v1', 'Synthetic Test Book', 'Synthetic Operator',
    array['synthetic-story-01'], '[{"id":"synthetic-story-01","title":"The Lantern on Cedar Hill","author":"Mina Aster (fictional)"}]'::jsonb,
    24, 'green', '20261213-v1', 1480, clock_timestamp()
  );
  update public.amuhon_private_synthetic_order_flow_tests
  set status = 'checkout_created', stripe_checkout_session_id = 'cs_test_synthetic123', checkout_created_at = clock_timestamp()
  where order_id = test_order_id;

  first_result := public.apply_amuhon_private_synthetic_order_test_payment_v1(
    test_order_id, 'cs_test_synthetic123', event_id, payment_intent_id, 1480, false
  );
  duplicate_result := public.apply_amuhon_private_synthetic_order_test_payment_v1(
    test_order_id, 'cs_test_synthetic123', event_id, payment_intent_id, 1480, false
  );
  if first_result->>'state' <> 'paid' or duplicate_result->>'state' <> 'already_paid' then
    raise exception '[PAYMENT] initial or duplicate synthetic payment result is invalid';
  end if;

  captured := public.mark_private_synthetic_notice_capture_v1(test_order_id, event_id);
  if not captured or not public.mark_private_synthetic_notice_capture_v1(test_order_id, event_id) then
    raise exception '[NOTIFICATION] capture-state idempotency failed';
  end if;

  begin
    perform public.apply_amuhon_private_synthetic_order_test_payment_v1(
      test_order_id, 'cs_test_synthetic123', event_id, payment_intent_id, 1480, true
    );
  exception when others then rejected := true;
  end;
  if not rejected then raise exception '[LIVE MODE] synthetic payment RPC accepted livemode=true'; end if;

  if not exists (
    select 1 from public.amuhon_private_synthetic_order_flow_tests
    where order_id = test_order_id and status = 'paid' and amount_yen = 1480 and
      notification_capture_state = 'captured' and stripe_event_id = event_id
  ) then raise exception '[STATE] synthetic payment state is inconsistent'; end if;
end
$synthetic_flow_test$;
rollback;
