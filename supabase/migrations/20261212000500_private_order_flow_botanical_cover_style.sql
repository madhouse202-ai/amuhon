-- Extend only the owner-only ordinary-order rehearsal ledger to accept the
-- new botanical cover. Existing rows and other fixed demo tables are unchanged.
begin;

alter table public.amuhon_private_staging_order_flow_tests
  drop constraint if exists amuhon_private_staging_order_flow_tests_cover_style_check;

alter table public.amuhon_private_staging_order_flow_tests
  add constraint amuhon_private_staging_order_flow_tests_cover_style_check
  check (cover_style in ('classic', 'free', 'botanical'));

commit;
