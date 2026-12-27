-- Append to official-rights-gate.sql in a disposable database. Work 1 already has manual B.
create function pg_temp.reload_catalog(digest text, changed text default null)
returns void language plpgsql as $$
declare old_id uuid; next_id uuid:=gen_random_uuid();
begin
  select import_id into strict old_id from amuhon_aozora_rights_catalog_imports where state='current';
  insert into amuhon_aozora_rights_catalog_imports
    select next_id,source_url,source_csv_name,now(),repeat(digest,64),source_row_count,work_count,
      person_count,(select count(*) from amuhon_aozora_rights_catalog_parties where import_id=old_id),
      source_date,'loading' from amuhon_aozora_rights_catalog_imports where import_id=old_id;
  insert into amuhon_aozora_rights_catalog_works
    select (jsonb_populate_record(w,jsonb_build_object('import_id',next_id,
      'rights_facts_sha256',case when work_id=changed then repeat('c',64) else repeat('a',64) end,
      'work_copyright_flags',case when work_id='3' then array['不明'] else work_copyright_flags end))).*
    from amuhon_aozora_rights_catalog_works w where import_id=old_id;
  insert into amuhon_aozora_rights_catalog_parties
    select (jsonb_populate_record(p,jsonb_build_object('import_id',next_id))).*
    from amuhon_aozora_rights_catalog_parties p where import_id=old_id;
  perform activate_amuhon_aozora_rights_catalog_import_v1(next_id);
end $$;

-- The prior fixture ends with manual B on work 1. Reject the co-author of 5 only.
begin;
select pg_temp.check_scope(array['4','5','11']);
insert into amuhon_aozora_author_cohorts
  (person_id,official_name,review_status,policy_id,policy_version,policy_sha256,
   criteria_version,criteria_sha256,criteria_definition,created_by)
values ('2','丙','rejected','AMUHON-AOZORA-COMMERCIAL-USE','2.0.0',repeat('a',64),
        '1.0.0',repeat('b',64),'{}',gen_random_uuid());
select pg_temp.reload_catalog('7');
select pg_temp.check_scope(array['4','11']);
rollback;

do $$
declare actor text:=gen_random_uuid()::text;
begin
  perform record_amuhon_aozora_rights_manual_decision_v1('4','C','test','test',null,actor);
  perform record_amuhon_aozora_rights_approval_v1('5','revoke','test','test',null,actor);
  perform record_amuhon_aozora_rights_publication_v1('11','suspend','test',actor);
  perform pg_temp.check_scope('{}');
  perform pg_temp.reload_catalog('e');
  perform pg_temp.check_scope('{}');
  assert _amuhon_aozora_rights_state_v1('1')->>'effectiveClass'='B';
  assert _amuhon_aozora_rights_state_v1('4')->>'effectiveClass'='C';
  assert _amuhon_aozora_rights_state_v1('5')->>'formalApprovalStatus'='承認停止';
  assert _amuhon_aozora_rights_state_v1('11')->>'publicationStatus'='停止中';
  assert get_admin_amuhon_aozora_rights_summary_v1()->>'aApprovalTargetCount'='1';
  perform record_amuhon_aozora_rights_manual_decision_v1('1','A','review','evidence',null,actor);
  perform record_amuhon_aozora_rights_manual_decision_v1('4','A','review','evidence',null,actor);
  perform record_amuhon_aozora_rights_manual_decision_v1('5','A','review','evidence',null,actor);
  perform pg_temp.check_scope(array['1','4']);
  perform set_amuhon_work_rights_manual_stop_v1('4','stop','test',actor);
  perform pg_temp.reload_catalog('d','1');
  perform pg_temp.check_scope('{}');
  assert _amuhon_aozora_rights_state_v1('1')->>'factsCurrent'='false';
  assert _amuhon_aozora_rights_state_v1('1')->>'effectiveClass'='B';
  perform pg_temp.reload_catalog('b');
  perform pg_temp.check_scope('{}');
  perform record_amuhon_aozora_rights_manual_decision_v1('1','A','review','evidence',null,actor);
  perform set_amuhon_work_rights_manual_stop_v1('4','resume','review',actor);
  perform pg_temp.check_scope(array['1','4']);
  perform record_private_demo_scope_decision('author','1','ng','test',actor::uuid);
  perform pg_temp.reload_catalog('a');
  perform pg_temp.check_scope('{}');
  assert get_amuhon_private_staging_a_rights_candidates_v1(null)='[]'::jsonb;
  perform record_private_demo_scope_decision('author','1','restore','test',actor::uuid);
  perform pg_temp.check_scope(array['1','4']);
  perform record_private_demo_scope_decision('work','4','ng','test',actor::uuid);
  perform pg_temp.reload_catalog('8','1');
  perform pg_temp.check_scope('{}');
  perform record_amuhon_aozora_rights_manual_decision_v1('1','A','review','new version',null,actor);
  perform pg_temp.check_scope(array['1']);
  perform record_private_demo_scope_decision('work','4','restore','test',actor::uuid);
  perform pg_temp.check_scope(array['1','4']);
  perform record_amuhon_aozora_rights_approval_v1('1','suspend','test','test',null,actor);
  perform record_amuhon_aozora_rights_publication_v1('4','unpublish','test',actor);
  perform pg_temp.reload_catalog('9','1');
  perform pg_temp.check_scope('{}');
  assert (select count(*) from amuhon_aozora_rights_manual_decision_events where work_id='1')=4;
  assert not has_table_privilege('authenticated','public._amuhon_catalog_controls_v1','select');
  assert not exists ((table original_orders except table amuhon_orders) union all
                     (table amuhon_orders except table original_orders));
end $$;
\echo PASS catalog controls, review, release, order integrity
