-- Disposable PostgreSQL only. Load rights migrations through 20261221000100 first.
-- Deliberately abort if there is already an order table or a catalog.
\set ON_ERROR_STOP on
create table public.amuhon_orders (id int primary key, status text, book_snapshot jsonb);
insert into public.amuhon_orders values (1,'paid','{"test":true}');
create temp table original_orders as table public.amuhon_orders;
insert into public.amuhon_aozora_rights_catalog_imports
values (gen_random_uuid(),'https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip',
  'fixture.csv',now(),repeat('f',64),14,11,3,14,'2026-12-25','current');

insert into public.amuhon_aozora_rights_catalog_works (
  import_id, work_id,title,author,author_person_ids,contributors,source_metadata,
  card_url,text_url,xhtml_url,base_information,work_copyright_flags,missing_work_flag_rows,
  person_copyright_flags,missing_person_flag_rows,incomplete_contributor_rows,
  official_classification,automatic_classification,automatic_reasons,technical_status,
  technical_reasons,verified_edition_sha256,distinct_author_count,other_role_count,rights_facts_sha256,source_data)
select import_id,n::text,'試作','甲',case when n=5 then array['1','2'] else array['1'] end,
  '[{"name":"甲","role":"著者"}]'::jsonb ||
    case when n in (4,6) then '[{"name":"乙","role":"翻訳者"}]'::jsonb
         when n=5 then '[{"name":"丙","role":"著者"}]'::jsonb else '[]'::jsonb end,
  '{}','card','txt','html','底本',
  case when n=2 then array['あり'] when n=3 then '{}'::text[] else array['なし'] end,0,
  array['なし'],case when n=8 then 1 else 0 end,0,
  case when n=2 then '著作権あり' when n in (3,7) then '不明' else '著作権なし' end,
  case when n=2 then 'C' when n in (3,10) then 'B' else 'A' end,
  '{}',case when n=11 then '要対応' else '未確認' end,'{}',repeat('b',64),
  case when n=5 then 2 else 1 end,0,repeat('a',64),'{}'
from public.amuhon_aozora_rights_catalog_imports cross join generate_series(1,11) n;

insert into public.amuhon_aozora_rights_catalog_parties
select w.import_id,w.work_id,pos,case c->>'name' when '甲' then '1' when '丙' then '2' else '3' end,
  c->>'name',c->>'role','','',case when work_id='6' and pos=2 then 'あり' else 'なし' end,1
from public.amuhon_aozora_rights_catalog_works w,
  jsonb_array_elements(w.contributors) with ordinality a(c,pos)
where work_id <> '9';

do $$
begin
  perform public.record_amuhon_aozora_rights_manual_decision_v1(
    id,'A','fixture','fixture','fixture',gen_random_uuid()::text)
    from unnest(array['2','3','10']) id;
  if not (public.get_amuhon_private_staging_a_rights_candidates_v1(null)
      @> jsonb_build_array(jsonb_build_array('2',repeat('a',64)))) then
    raise exception 'legacy override not reproduced';
  end if;
end $$;

\ir ../../supabase/migrations/20261225000100_official_rights_gate.sql

create temporary view snapshots as
select work_id, jsonb_build_object('id',work_id,'title',title,'author',author,'cardUrl',card_url,
  'xhtmlUrl',xhtml_url,'textUrl',text_url,'contributors',contributors,'sourceMetadata',source_metadata,
  'sourceSha256',verified_edition_sha256,'catalogRights',jsonb_build_object(
    'classification',automatic_classification,'workFactsSha256',rights_facts_sha256,
    'workCopyrightFlags',work_copyright_flags,'catalogPersonCopyrightFlags',person_copyright_flags,
    'missingWorkCopyrightFlagRows',0,'missingPersonCopyrightFlagRows',0,'incompleteContributorRows',0,
    'catalogIssues','[]'::jsonb,'sourceMetadataConflicts','[]'::jsonb,
    'contributors',(select jsonb_agg(jsonb_build_object('name',person_name,'role',role,
       'personIds',array[person_id],'copyrightFlags',array['なし'],'missingCopyrightFlagRows',0)
       order by relation_ordinal) from public.amuhon_aozora_rights_catalog_parties p
       where p.work_id=w.work_id and p.import_id=w.import_id))) as item
from public.amuhon_aozora_rights_catalog_works w
where exists (select from public.amuhon_aozora_rights_catalog_imports i
              where i.import_id=w.import_id and i.state='current');

create function pg_temp.check_scope(expected text[]) returns void language plpgsql as $$
declare shelf jsonb := public.get_amuhon_public_aozora_rights_work_ids_v1(); r record; ok boolean;
begin
  if jsonb_array_length(shelf) <> cardinality(expected) then raise exception 'shelf count %',jsonb_array_length(shelf); end if;
  for r in select * from snapshots loop
    ok := r.work_id = any(expected);
    if (shelf @> jsonb_build_array(jsonb_build_object('workId',r.work_id))) is distinct from ok
      or (public._amuhon_aozora_rights_state_v1(r.work_id)->>'canUse')::boolean is distinct from ok
      or (public.check_amuhon_works_commercial_rights_v1(jsonb_build_array(r.item))->>'approved')::boolean is distinct from ok
      or public._amuhon_book_works_rights_approved_v1(jsonb_build_array(r.item),true) is distinct from ok
      then raise exception 'scope mismatch fixture %',r.work_id; end if;
  end loop;
end $$;

do $$
declare normal text[] := array['1','4','5','11']; actor uuid := gen_random_uuid(); original jsonb; changed jsonb;
begin
  perform pg_temp.check_scope(normal);
  if public.get_admin_amuhon_aozora_rights_summary_v1()->>'aApprovalTargetCount' is distinct from '4'
    or public._amuhon_aozora_rights_state_v1('11')->>'technicalStatus' is distinct from '要対応'
    or public._amuhon_aozora_rights_state_v1('1')->>'formalApprovalStatus' is distinct from '未承認'
    then raise exception 'summary or separation'; end if;
  perform public.record_private_demo_scope_decision('author','2','ng','fixture',actor);
  perform pg_temp.check_scope(array['1','4','11']);
  perform public.record_private_demo_scope_decision('author','2','restore','fixture',actor);
  perform pg_temp.check_scope(normal);
  perform public.record_private_demo_scope_decision('work','4','ng','fixture',actor);
  perform pg_temp.check_scope(array['1','5','11']);
  perform public.record_private_demo_scope_decision('work','4','restore','fixture',actor);
  perform pg_temp.check_scope(normal);
  perform public.set_amuhon_work_rights_manual_stop_v1('1','stop','fixture',actor::text);
  perform pg_temp.check_scope(array['4','5','11']);
  perform public.set_amuhon_work_rights_manual_stop_v1('1','resume','fixture',actor::text);
  perform pg_temp.check_scope(normal);
  perform public.record_amuhon_aozora_rights_manual_decision_v1('1','B','fixture','fixture',null,actor::text);
  perform pg_temp.check_scope(array['4','5','11']);
  select item into original from snapshots where work_id='4';
  foreach changed in array array[
    original || '{"title":"別題"}',original || '{"sourceMetadata":{"baseText":"別版"}}',
    original || jsonb_build_object('sourceSha256',repeat('c',64)),
    jsonb_set(original,'{catalogRights,workFactsSha256}',to_jsonb(repeat('d',64))),
    jsonb_set(original,'{catalogRights,contributors,1,copyrightFlags}','["あり"]'),
    jsonb_set(original,'{catalogRights,sourceMetadataConflicts}','["baseText"]')
  ] loop
    if public._amuhon_book_works_rights_approved_v1(jsonb_build_array(changed),false) is not false
      then raise exception 'edition mismatch accepted'; end if;
  end loop;
  if (select count(*) from public.amuhon_private_demo_scope_decision_log) <> 4 or
     (select count(*) from public.amuhon_work_rights_manual_stop_events) <> 2 or
     exists ((table original_orders except table public.amuhon_orders) union all
             (table public.amuhon_orders except table original_orders))
    then raise exception 'history or order mutation'; end if;
end $$;
\echo PASS official rights gate
