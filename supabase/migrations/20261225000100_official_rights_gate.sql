begin;

-- Apply after 20261221000100. Preserve all classification, license and event records.
-- A manual decision may narrow the eligible set but cannot extend it.
create or replace function public._amuhon_official_rights_clear_v1(
  w public.amuhon_aozora_rights_catalog_works
) returns boolean language sql stable strict set search_path = pg_catalog, pg_temp as $$
  select w.automatic_classification = 'A'
    and w.official_classification = '著作権なし'
    and w.work_copyright_flags = array['なし']
    and w.person_copyright_flags = array['なし']
    and w.missing_work_flag_rows = 0 and w.missing_person_flag_rows = 0
    and w.incomplete_contributor_rows = 0 and cardinality(w.catalog_issues) = 0
    and cardinality(w.author_person_ids) > 0
    and coalesce((
      select bool_and(p.person_copyright_flag = 'なし'
          and coalesce(p.person_id, '') ~ '^[0-9]{1,12}$'
          and btrim(p.person_name) <> '' and btrim(p.role) <> '')
        and array_agg(distinct p.person_id) filter (where p.role in ('著者','作者','原著者'))
          @> w.author_person_ids
        and w.author_person_ids @> array_agg(distinct p.person_id) filter (where p.role in ('著者','作者','原著者'))
        and jsonb_agg(jsonb_build_object('name', p.person_name, 'role', p.role)) @> w.contributors
        and w.contributors @> jsonb_agg(jsonb_build_object('name', p.person_name, 'role', p.role))
      from public.amuhon_aozora_rights_catalog_parties p
      where p.import_id = w.import_id and p.work_id = w.work_id
    ), false);
$$;
revoke all on function public._amuhon_official_rights_clear_v1(public.amuhon_aozora_rights_catalog_works)
  from public, anon, authenticated, service_role;

create or replace function public._amuhon_aozora_rights_state_v1(p_work_id text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  target public.amuhon_aozora_rights_catalog_works%rowtype;
  active_policy boolean := false;
  active_policy_version text;
  latest_policy_action text;
  manual_event public.amuhon_aozora_rights_manual_decision_events%rowtype;
  approval_event public.amuhon_aozora_rights_approval_events%rowtype;
  publication_event public.amuhon_aozora_rights_publication_events%rowtype;
  technical_event public.amuhon_aozora_rights_technical_events%rowtype;
  effective_class text;
  approval_status text := '未承認';
  publication_status text := '未公開';
  effective_technical text;
  effective_edition_sha text;
  stopped boolean := false;
  approval_held boolean := false;
  auto_approval_eligible boolean := false;
begin
  select work.* into target from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id = work.import_id
   where work.work_id = p_work_id and imp.state = 'current';
  if not found then return jsonb_build_object('found', false, 'canUse', false); end if;
  select policy_version into active_policy_version from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_status = 'active' and legal_review_status = 'confirmed'
   order by created_at desc, policy_version desc limit 1;
  if found then
    select action into latest_policy_action from public.amuhon_aozora_rights_policy_events
     where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = active_policy_version
     order by event_id desc limit 1;
    active_policy := coalesce(latest_policy_action = 'activated', false);
  end if;
  select * into manual_event from public.amuhon_aozora_rights_manual_decision_events
   where work_id = target.work_id order by event_id desc limit 1;
  if found and manual_event.import_id = target.import_id and manual_event.rights_facts_sha256 = target.rights_facts_sha256 then
    effective_class := manual_event.decision;
  else effective_class := target.automatic_classification; end if;
  select * into approval_event from public.amuhon_aozora_rights_approval_events
   where work_id = target.work_id order by event_id desc limit 1;
  approval_held := found and approval_event.import_id = target.import_id and
    approval_event.rights_facts_sha256 = target.rights_facts_sha256 and approval_event.action in ('suspend','revoke');
  auto_approval_eligible := effective_class = 'A' and not approval_held and
    public._amuhon_official_rights_clear_v1(target);
  if active_policy and auto_approval_eligible then approval_status := '承認済み';
  elsif approval_held then approval_status := '承認停止'; end if;
  select * into publication_event from public.amuhon_aozora_rights_publication_events
   where work_id = target.work_id order by event_id desc limit 1;
  if found and publication_event.import_id = target.import_id and publication_event.rights_facts_sha256 = target.rights_facts_sha256 then
    if publication_event.action = 'publish' then publication_status := '公開中';
    elsif publication_event.action = 'suspend' then publication_status := '停止中'; end if;
  end if;
  stopped := public._amuhon_work_rights_manual_stop_active_v1(target.work_id);
  if stopped then publication_status := '停止中'; end if;
  effective_technical := target.technical_status;
  effective_edition_sha := target.verified_edition_sha256;
  select * into technical_event from public.amuhon_aozora_rights_technical_events
   where work_id = target.work_id order by event_id desc limit 1;
  if found and technical_event.import_id = target.import_id and technical_event.rights_facts_sha256 = target.rights_facts_sha256 then
    effective_technical := technical_event.technical_status;
    effective_edition_sha := technical_event.verified_edition_sha256;
  end if;
  return jsonb_build_object(
    'found', true, 'workId', target.work_id, 'automaticClass', target.automatic_classification,
    'effectiveClass', effective_class, 'officialClassification', target.official_classification,
    'technicalStatus', effective_technical, 'formalApprovalStatus', approval_status,
    'publicationStatus', publication_status, 'manualStop', stopped, 'policyActive', active_policy,
    'activePolicyVersion', active_policy_version, 'factsCurrent', true,
    'automaticApprovalEligible', auto_approval_eligible,
    'verifiedEditionSha256', effective_edition_sha,
    'canUse', auto_approval_eligible and publication_status <> '停止中'
      and not public._amuhon_scope_ng_v1(target.work_id, target.author_person_ids)
  );
end;
$$;
revoke all on function public._amuhon_aozora_rights_state_v1(text) from public, anon, authenticated, service_role;

create or replace function public.get_amuhon_private_staging_a_rights_candidates_v1(
  p_work_ids text[] default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_work_ids is not null and (
    cardinality(p_work_ids) not between 1 and 10 or
    array_position(p_work_ids, null) is not null or
    cardinality(p_work_ids) <> (select count(distinct requested.work_id) from unnest(p_work_ids) as requested(work_id)) or
    exists (select 1 from unnest(p_work_ids) as requested(work_id) where requested.work_id !~ '^[0-9]{1,12}$')
  ) then
    raise exception using errcode = '22023', message = 'PRIVATE_STAGING_RIGHTS_SCOPE_INPUT_INVALID';
  end if;

  return (
    with current_work as (
      select work.*, work as catalog_record
      from public.amuhon_aozora_rights_catalog_works as work
      join public.amuhon_aozora_rights_catalog_imports as import
        on import.import_id = work.import_id and import.state = 'current'
      where p_work_ids is null or work.work_id = any(p_work_ids)
    ), latest_manual as (
      select distinct on (event.work_id)
        event.work_id, event.import_id, event.rights_facts_sha256, event.decision
      from public.amuhon_aozora_rights_manual_decision_events as event
      join current_work as work on work.work_id = event.work_id
      order by event.work_id, event.event_id desc
    ), latest_approval as (
      select distinct on (event.work_id)
        event.work_id, event.import_id, event.rights_facts_sha256, event.action
      from public.amuhon_aozora_rights_approval_events as event
      join current_work as work on work.work_id = event.work_id
      order by event.work_id, event.event_id desc
    ), latest_publication as (
      select distinct on (event.work_id)
        event.work_id, event.import_id, event.rights_facts_sha256, event.action
      from public.amuhon_aozora_rights_publication_events as event
      join current_work as work on work.work_id = event.work_id
      order by event.work_id, event.event_id desc
    ), latest_stop as (
      select distinct on (event.work_id) event.work_id, event.action
      from public.amuhon_work_rights_manual_stop_events as event
      join current_work as work on work.work_id = event.work_id
      order by event.work_id, event.event_id desc
    ), effective as (
      select work.work_id, work.import_id, work.rights_facts_sha256,
        public._amuhon_official_rights_clear_v1(work.catalog_record) as official_clear,
        case when manual.import_id = work.import_id and manual.rights_facts_sha256 = work.rights_facts_sha256
          then manual.decision else work.automatic_classification end as effective_class,
        (approval.import_id = work.import_id and approval.rights_facts_sha256 = work.rights_facts_sha256 and
          approval.action in ('suspend', 'revoke')) as approval_held,
        (publication.import_id = work.import_id and publication.rights_facts_sha256 = work.rights_facts_sha256 and
          publication.action = 'suspend') as publication_suspended,
        (stop.action = 'stop') as manual_stopped
      from current_work as work
      left join latest_manual as manual on manual.work_id = work.work_id
      left join latest_approval as approval on approval.work_id = work.work_id
      left join latest_publication as publication on publication.work_id = work.work_id
      left join latest_stop as stop on stop.work_id = work.work_id
    ), eligible as (
      select work.work_id, work.rights_facts_sha256
      from effective as work
      where work.effective_class = 'A' and work.official_clear
        and not coalesce(work.approval_held, false)
        and not coalesce(work.publication_suspended, false)
        and not coalesce(work.manual_stopped, false)
    )
    select coalesce(jsonb_agg(jsonb_build_array(work_id, rights_facts_sha256) order by work_id), '[]'::jsonb)
    from eligible
  );
end;
$$;
alter function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) owner to postgres;
revoke all on function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) to service_role;

create or replace function public.get_admin_amuhon_aozora_rights_summary_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with current_work as (
    select work.*, work as catalog_record from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id = work.import_id
    where imp.state = 'current'
  ), latest_manual as (
    select distinct on (event.work_id) event.*
    from public.amuhon_aozora_rights_manual_decision_events event
    join current_work work on work.work_id = event.work_id
    order by event.work_id, event.event_id desc
  ), latest_approval as (
    select distinct on (event.work_id) event.*
    from public.amuhon_aozora_rights_approval_events event
    join current_work work on work.work_id = event.work_id
    order by event.work_id, event.event_id desc
  ), effective as (
    select work.*,
      case when manual.import_id = work.import_id and manual.rights_facts_sha256 = work.rights_facts_sha256
        then manual.decision else work.automatic_classification end as effective_class,
      (approval.import_id = work.import_id and approval.rights_facts_sha256 = work.rights_facts_sha256 and
        approval.action in ('suspend', 'revoke')) as approval_held
    from current_work work
    left join latest_manual manual on manual.work_id = work.work_id
    left join latest_approval approval on approval.work_id = work.work_id
  ), classified as (
    select effective.*,
      (effective_class = 'A' and not coalesce(approval_held, false) and
        public._amuhon_official_rights_clear_v1(catalog_record))
        as auto_approval_eligible
    from effective
  ), selected_policy as (
    select registry.policy_id, registry.policy_version, registry.policy_status, registry.legal_review_status
    from public.amuhon_aozora_rights_policy_registry registry
    where registry.policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
    order by (registry.policy_status = 'active' and registry.legal_review_status = 'confirmed') desc,
      string_to_array(registry.policy_version, '.')::integer[] desc, registry.created_at desc
    limit 1
  ), selected_policy_event as (
    select event.action from public.amuhon_aozora_rights_policy_events event
    join selected_policy policy on policy.policy_id = event.policy_id and policy.policy_version = event.policy_version
    order by event.event_id desc limit 1
  ), policy_state as (
    select policy.policy_version,
      (policy.policy_status = 'active' and policy.legal_review_status = 'confirmed' and event.action = 'activated') as active
    from selected_policy policy left join selected_policy_event event on true
  )
  select jsonb_build_object(
    'totalWorks', count(*),
    'automaticClassCounts', jsonb_build_object(
      'A', count(*) filter (where automatic_classification = 'A'),
      'B', count(*) filter (where automatic_classification = 'B'),
      'C', count(*) filter (where automatic_classification = 'C')
    ),
    'effectiveClassCounts', jsonb_build_object(
      'A', count(*) filter (where effective_class = 'A'),
      'B', count(*) filter (where effective_class = 'B'),
      'C', count(*) filter (where effective_class = 'C')
    ),
    'formalApprovalCounts', jsonb_build_object(
      'approved', count(*) filter (where policy.active and auto_approval_eligible),
      'suspended', count(*) filter (where coalesce(approval_held, false)),
      'unapproved', count(*) filter (where not (policy.active and auto_approval_eligible) and not coalesce(approval_held, false))
    ),
    'aApprovalTargetCount', count(*) filter (where auto_approval_eligible),
    'policyActive', coalesce(bool_or(policy.active), false),
    'policyVersion', (select policy_version from selected_policy limit 1),
    'approvalPreview', coalesce((
      select jsonb_agg(jsonb_build_object('workId', sample.work_id, 'title', sample.title, 'author', sample.author)
        order by sample.work_id)
      from (select work_id, title, author from classified where auto_approval_eligible order by work_id limit 5) sample
    ), '[]'::jsonb)
  )
  from classified left join policy_state policy on true;
$$;
revoke all on function public.get_admin_amuhon_aozora_rights_summary_v1() from public, anon, authenticated, service_role;
grant execute on function public.get_admin_amuhon_aozora_rights_summary_v1() to service_role;

create or replace function public._amuhon_book_works_rights_approved_v1(
  p_works jsonb,
  p_require_notice boolean default false
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target_work jsonb;
  state jsonb;
  target public.amuhon_aozora_rights_catalog_works%rowtype;
  count_works integer := 0;
begin
  if jsonb_typeof(p_works) is distinct from 'array' or jsonb_array_length(p_works) not between 1 and 100 then
    return false;
  end if;
  for target_work in select item.value from jsonb_array_elements(p_works) item(value) loop
    count_works := count_works + 1;
    if jsonb_typeof(target_work) is distinct from 'object' or coalesce(target_work ->> 'id','') !~ '^[0-9]{1,12}$' then
      return false;
    end if;
    state := public._amuhon_aozora_rights_state_v1(target_work ->> 'id');
    if coalesce((state ->> 'canUse')::boolean, false) is not true or
       coalesce((state ->> 'automaticApprovalEligible')::boolean, false) is not true or
       coalesce(target_work ->> 'sourceSha256','') !~ '^[a-f0-9]{64}$' or
       (state ->> 'verifiedEditionSha256' is not null and
        target_work ->> 'sourceSha256' is distinct from state ->> 'verifiedEditionSha256') then
      return false;
    end if;
    select work.* into target
      from public.amuhon_aozora_rights_catalog_works work
      join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id = work.import_id
     where work.work_id = target_work ->> 'id' and imp.state = 'current';
    if not found or target.title is distinct from target_work ->> 'title' or
       target.author is distinct from target_work ->> 'author' or
       target.card_url is distinct from target_work ->> 'cardUrl' or
       target.text_url is distinct from target_work ->> 'textUrl' or
       target.xhtml_url is distinct from target_work ->> 'xhtmlUrl' or
       target.contributors is distinct from target_work -> 'contributors' or
       target_work -> 'sourceMetadata' is distinct from target.source_metadata then
      return false;
    end if;
    -- Recheck the edition snapshot, including all roles, independently of manual A.
    if (target_work -> 'catalogRights') @> '{
          "missingWorkCopyrightFlagRows":0, "missingPersonCopyrightFlagRows":0,
          "incompleteContributorRows":0
        }'::jsonb is not true or
       (target_work #> '{catalogRights,workCopyrightFlags}') is distinct from to_jsonb(target.work_copyright_flags) or
       (target_work #> '{catalogRights,catalogPersonCopyrightFlags}') is distinct from to_jsonb(target.person_copyright_flags) or
       (target_work #> '{catalogRights,sourceMetadataConflicts}') is distinct from '[]'::jsonb or
       (target_work #> '{catalogRights,catalogIssues}') is distinct from '[]'::jsonb or
       jsonb_array_length(target_work #> '{catalogRights,contributors}') is distinct from jsonb_array_length(target.contributors) or
       (select jsonb_agg(jsonb_build_object('name', person ->> 'name', 'role', person ->> 'role') order by pos)
          from jsonb_array_elements(target_work #> '{catalogRights,contributors}') with ordinality c(person,pos)
          where person -> 'copyrightFlags' = '["なし"]'::jsonb and person -> 'missingCopyrightFlagRows' = '0'::jsonb
            and person -> 'personIds' = (
              select jsonb_agg(distinct p.person_id order by p.person_id)
              from public.amuhon_aozora_rights_catalog_parties p
              where p.import_id = target.import_id and p.work_id = target.work_id
                and p.person_name = person ->> 'name' and p.role = person ->> 'role'
            )) is distinct from target.contributors then
      return false;
    end if;
    if (target_work #>> '{catalogRights,classification}') is distinct from target.automatic_classification or
       (target_work #>> '{catalogRights,workFactsSha256}') is distinct from target.rights_facts_sha256 then
      return false;
    end if;
  end loop;
  return count_works = jsonb_array_length(p_works);
exception when others then
  return false;
end;
$$;
revoke all on function public._amuhon_book_works_rights_approved_v1(jsonb, boolean)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
