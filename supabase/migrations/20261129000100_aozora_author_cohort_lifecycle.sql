begin;

do $dependency_check$
begin
  if to_regclass('public.amuhon_aozora_author_cohorts') is null or
     to_regclass('public.amuhon_aozora_author_cohort_assessment_runs') is null or
     to_regclass('public.amuhon_aozora_author_cohort_work_assessments') is null or
     to_regclass('public.amuhon_aozora_author_cohort_exceptions') is null or
     to_regclass('public.amuhon_aozora_author_cohort_events') is null or
     to_regclass('public.amuhon_aozora_rights_policy_registry') is null or
     to_regprocedure('public._amuhon_aozora_work_in_approved_scope_v1(text,text,text,text,text,boolean,text)') is null then
    raise exception 'AUTHOR_COHORT_MIGRATIONS_001_TO_003_REQUIRED';
  end if;
end;
$dependency_check$;

alter table public.amuhon_aozora_author_cohorts
  add column if not exists approved_assessment_id uuid,
  add column if not exists approved_classification_runtime jsonb,
  add column if not exists permission_conditions text;
do $approved_assessment_fk$
begin
  alter table public.amuhon_aozora_author_cohorts
    add constraint amuhon_author_cohort_approved_assessment_fk
    foreign key (approved_assessment_id) references public.amuhon_aozora_author_cohort_assessment_runs(assessment_id) on delete restrict;
exception when duplicate_object then null;
end;
$approved_assessment_fk$;

create table if not exists public.amuhon_aozora_author_cohort_work_rights_cache (
  work_id text primary key check (work_id ~ '^[0-9]{1,12}$'),
  person_id text not null references public.amuhon_aozora_author_cohorts(person_id) on delete restrict,
  policy_id text not null,
  policy_version text not null,
  policy_sha256 text not null check (policy_sha256 ~ '^[a-f0-9]{64}$'),
  criteria_sha256 text not null check (criteria_sha256 ~ '^[a-f0-9]{64}$'),
  classification_runtime jsonb not null,
  facts_sha256 text not null check (facts_sha256 ~ '^[a-f0-9]{64}$'),
  permission_conditions text not null check (length(btrim(permission_conditions)) between 1 and 1000),
  catalog_fetched_at timestamptz not null,
  catalog_sha256 text not null check (catalog_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz not null default clock_timestamp()
);
create index if not exists amuhon_author_cohort_work_rights_cache_person_idx
  on public.amuhon_aozora_author_cohort_work_rights_cache(person_id, work_id);
alter table public.amuhon_aozora_author_cohort_work_rights_cache enable row level security;
revoke all on public.amuhon_aozora_author_cohort_work_rights_cache from public, anon, authenticated, service_role;

-- This predicate is shared by order checks and catalog discovery. Its inputs
-- are assembled server-side from the current official catalog; browser fields
-- are never used as a rights decision. Row/advisory locks serialize it with
-- cohort suspension and per-work exceptions.
create or replace function public._amuhon_aozora_author_cohort_work_eligible_v1(p_work jsonb)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_id text;
  v_person_id text;
  v_rights jsonb;
  v_person jsonb;
  v_cohort public.amuhon_aozora_author_cohorts%rowtype;
  v_policy public.amuhon_aozora_rights_policy_registry%rowtype;
  v_has_active_exception boolean;
  v_is_approved_work boolean;
  v_is_latest_work boolean;
  v_was_approved_work boolean;
  v_latest_runtime jsonb;
  v_latest_criteria_sha256 text;
begin
  if jsonb_typeof(p_work) is distinct from 'object' then return false; end if;
  v_id := p_work ->> 'id';
  v_rights := p_work -> 'catalogRights';
  if coalesce(v_id, '') !~ '^[0-9]{1,12}$' or jsonb_typeof(v_rights) is distinct from 'object' or
     v_rights ->> 'schema' is distinct from 'amuhon-aozora-commercial-rights/v1' or
     v_rights ->> 'classification' is distinct from 'A' or
     v_rights ->> 'basis' is distinct from 'official_aozora_copyright_flags' or
     v_rights -> 'workCopyrightFlags' is distinct from '["なし"]'::jsonb or
     coalesce((v_rights ->> 'missingWorkCopyrightFlagRows')::integer, -1) <> 0 or
     v_rights -> 'catalogPersonCopyrightFlags' is distinct from '["なし"]'::jsonb or
     coalesce((v_rights ->> 'missingPersonCopyrightFlagRows')::integer, -1) <> 0 or
     coalesce((v_rights ->> 'incompleteContributorRows')::integer, -1) <> 0 or
     coalesce((v_rights ->> 'catalogRowCount')::integer, 0) < 1 or
     v_rights -> 'sourceMetadataConflicts' is distinct from '[]'::jsonb or
     v_rights -> 'catalogIssues' is distinct from '[]'::jsonb or
     v_rights -> 'reasons' is distinct from '["official_flags_none_single_author_scope"]'::jsonb or
     jsonb_typeof(v_rights -> 'contributors') is distinct from 'array' or
     jsonb_array_length(v_rights -> 'contributors') <> 1 or
     jsonb_array_length(coalesce(p_work -> 'contributors', '[]'::jsonb)) <> 1 or
     coalesce(v_rights ->> 'workFactsSha256', '') !~ '^[a-f0-9]{64}$' or
     jsonb_typeof(v_rights -> 'policy') is distinct from 'object' or
     jsonb_typeof(v_rights -> 'classificationRuntime') is distinct from 'object' or
     jsonb_typeof(v_rights -> 'cohortCriteria') is distinct from 'object' then
    return false;
  end if;

  select person.value into v_person
    from jsonb_array_elements(v_rights -> 'contributors') as person(value)
   where person.value ->> 'name' = p_work ->> 'author'
     and person.value ->> 'role' = (p_work -> 'contributors' -> 0 ->> 'role')
     and person.value ->> 'name' = (p_work -> 'contributors' -> 0 ->> 'name')
     and person.value ->> 'role' in ('著者', '作者', '原著者')
     and person.value -> 'copyrightFlags' = '["なし"]'::jsonb
     and coalesce((person.value ->> 'missingCopyrightFlagRows')::integer, -1) = 0
     and jsonb_typeof(person.value -> 'personIds') = 'array'
     and jsonb_array_length(person.value -> 'personIds') = 1
     and coalesce(person.value -> 'personIds' ->> 0, '') ~ '^[0-9]{1,12}$';
  if not found then return false; end if;
  v_person_id := v_person -> 'personIds' ->> 0;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_id, 0));
  select * into v_cohort
    from public.amuhon_aozora_author_cohorts as cohort
   where cohort.person_id = v_person_id
   for share;
  if not found or v_cohort.review_status <> 'approved' or v_cohort.publication_status <> 'published' or
     v_cohort.approved_by is null or v_cohort.approved_at is null or
     length(btrim(coalesce(v_cohort.approval_basis, ''))) = 0 or
     v_cohort.legal_review_status <> 'confirmed' or v_cohort.legal_reviewed_by is null or
     v_cohort.legal_reviewed_at is null or length(btrim(coalesce(v_cohort.legal_review_evidence, ''))) = 0 or
     v_cohort.published_by is null or v_cohort.published_at is null or
     v_cohort.approved_assessment_id is null or v_cohort.approved_classification_runtime is null or
     v_cohort.permission_conditions is null or
     v_cohort.policy_id is distinct from v_rights -> 'policy' ->> 'policyId' or
     v_cohort.policy_version is distinct from v_rights -> 'policy' ->> 'policyVersion' or
     v_cohort.policy_sha256 is distinct from v_rights -> 'policy' ->> 'policySha256' or
     v_cohort.criteria_version is distinct from v_rights -> 'cohortCriteria' ->> 'version' or
     v_cohort.criteria_sha256 is distinct from v_rights -> 'cohortCriteria' ->> 'sha256' or
     v_cohort.approved_classification_runtime is distinct from v_rights -> 'classificationRuntime' or
     v_cohort.criteria_definition ->> 'status' is distinct from 'active' or
     v_cohort.criteria_definition #> '{machineRules,requiredWorkCopyrightFlags}' is distinct from '["なし"]'::jsonb or
     v_cohort.criteria_definition #> '{machineRules,requiredPersonCopyrightFlags}' is distinct from '["なし"]'::jsonb or
     v_cohort.criteria_definition #> '{machineRules,allowTranslations}' is distinct from 'false'::jsonb or
     v_cohort.criteria_definition #> '{machineRules,allowAdaptations}' is distinct from 'false'::jsonb or
     v_cohort.criteria_definition #> '{machineRules,allowJointAuthorship}' is distinct from 'false'::jsonb or
     v_cohort.criteria_definition #>> '{machineRules,unknownOrConflictingFacts}' is distinct from 'hold' or
     v_cohort.criteria_definition #>> '{machineRules,copyrightPresent}' is distinct from 'exclude' then
    return false;
  end if;

  select * into v_policy from public.amuhon_aozora_rights_policy_registry as policy
   where policy.policy_id = v_cohort.policy_id and policy.policy_version = v_cohort.policy_version
     and policy.definition_sha256 = v_cohort.policy_sha256 and policy.policy_status = 'active'
     and policy.legal_review_status = 'confirmed'
     and length(btrim(coalesce(policy.approved_by, ''))) > 0 and policy.approved_at is not null
     and length(btrim(coalesce(policy.legal_reviewed_by, ''))) > 0 and policy.legal_reviewed_at is not null
     and length(btrim(coalesce(policy.legal_review_evidence, ''))) > 0;
  if not found then return false; end if;

  select run.classification_runtime, run.source_criteria_sha256
    into v_latest_runtime, v_latest_criteria_sha256
    from public.amuhon_aozora_author_cohort_assessment_runs as run
   where run.assessment_id = v_cohort.latest_assessment_id;
  if v_latest_runtime is distinct from v_cohort.approved_classification_runtime or
     v_latest_criteria_sha256 is distinct from v_cohort.criteria_sha256 then return false; end if;

  select exists (
    select 1 from public.amuhon_aozora_author_cohort_work_assessments as assessment
     where assessment.assessment_id = v_cohort.approved_assessment_id
       and assessment.work_id = v_id and assessment.disposition = 'candidate'
       and assessment.facts_sha256 = v_rights ->> 'workFactsSha256'
  ) into v_is_approved_work;
  select exists (
    select 1 from public.amuhon_aozora_author_cohort_work_assessments as assessment
     where assessment.assessment_id = v_cohort.latest_assessment_id
       and assessment.work_id = v_id and assessment.disposition = 'candidate'
       and assessment.facts_sha256 = v_rights ->> 'workFactsSha256'
  ) into v_is_latest_work;
  select exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as seen
    where seen.assessment_id = v_cohort.approved_assessment_id and seen.work_id = v_id) into v_was_approved_work;
  if not v_is_latest_work or (v_was_approved_work and not v_is_approved_work) or
     (not v_was_approved_work and not (
       v_cohort.automatic_new_works_approved and
       v_cohort.criteria_definition #>> '{machineRules,automaticNewWorks}' = 'true'
     )) then return false; end if;

  select exists (
    select 1 from public.amuhon_aozora_author_cohort_exceptions as exception
     join public.amuhon_aozora_author_cohorts as owner on owner.cohort_id = exception.cohort_id
     where owner.person_id = v_person_id and exception.work_id = v_id and exception.active
  ) into v_has_active_exception;
  if v_has_active_exception or public._amuhon_work_rights_manual_stop_active_v1(v_id) then return false; end if;
  if coalesce(v_rights ->> 'catalogFetchedAt', '') !~ '^\d{4}-\d{2}-\d{2}T' or
     coalesce(v_rights ->> 'catalogSha256', '') !~ '^[a-f0-9]{64}$' then return false; end if;
  return true;
exception when others then
  return false;
end;
$$;
revoke all on function public._amuhon_aozora_author_cohort_work_eligible_v1(jsonb) from public, anon, authenticated, service_role;

-- Preserve exact explicit scope and add a cohort-backed alternative. Order
-- check, claim, and finalization all call this function, so stop/exception and
-- policy state are re-read at each boundary.
create or replace function public._amuhon_aozora_work_in_approved_scope_v1(
  p_work_id text, p_policy_id text, p_policy_version text, p_policy_sha256 text, p_facts_sha256 text,
  p_require_notice boolean default false, p_rights_notice text default null
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  selected_disposition text;
  selected_facts_sha256 text;
  selected_scope_status text;
  selected_permission_conditions text;
  cohort_permission_conditions text;
begin
  if p_work_id is null or p_work_id !~ '^[0-9]{1,12}$' or p_policy_id is null or p_policy_version is null or
     coalesce(p_policy_sha256, '') !~ '^[a-f0-9]{64}$' or coalesce(p_facts_sha256, '') !~ '^[a-f0-9]{64}$' then
    return false;
  end if;
  if not exists (
    select 1 from public.amuhon_aozora_rights_policy_registry as policy
     where policy.policy_id = p_policy_id and policy.policy_version = p_policy_version
       and policy.definition_sha256 = p_policy_sha256 and policy.policy_status = 'active'
       and policy.legal_review_status = 'confirmed'
       and length(btrim(coalesce(policy.approved_by, ''))) between 1 and 200 and policy.approved_at is not null
       and length(btrim(coalesce(policy.legal_reviewed_by, ''))) between 1 and 200 and policy.legal_reviewed_at is not null
       and length(btrim(coalesce(policy.legal_review_evidence, ''))) between 1 and 1000
  ) then return false; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_work_id, 0));
  -- Cohort-level and work-level stops apply to legacy explicit scopes too.
  -- Locking the work first matches exception writes and PDF finalization;
  -- the cohort share lock serializes this decision with suspension/review.
  if public._amuhon_work_rights_manual_stop_active_v1(p_work_id) or exists (
    select 1 from public.amuhon_aozora_author_cohort_exceptions as exception
      where exception.work_id = p_work_id and exception.active
  ) then return false; end if;
  perform cohort.cohort_id
    from public.amuhon_aozora_author_cohorts as cohort
   where (cohort.review_status = 'suspended' or cohort.publication_status = 'suspended')
     and (
       exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as work
         where work.assessment_id = cohort.latest_assessment_id and work.work_id = p_work_id)
       or exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as work
         where work.assessment_id = cohort.approved_assessment_id and work.work_id = p_work_id)
     )
   order by cohort.person_id
   for share of cohort;
  if found then return false; end if;

  select member.disposition, member.facts_sha256, batch.scope_status, batch.permission_conditions
    into selected_disposition, selected_facts_sha256, selected_scope_status, selected_permission_conditions
    from public.amuhon_aozora_rights_scope_members as member
    join public.amuhon_aozora_rights_scope_batches as batch on batch.scope_id = member.scope_id
   where member.work_id = p_work_id and batch.policy_id = p_policy_id
     and batch.policy_version = p_policy_version and batch.policy_sha256 = p_policy_sha256
   order by batch.scope_id desc limit 1;
  if found and selected_scope_status = 'active' and selected_disposition = 'approved' and
     selected_facts_sha256 = p_facts_sha256 and
     (not p_require_notice or selected_permission_conditions = p_rights_notice) then
    return true;
  end if;

  select cache.permission_conditions into cohort_permission_conditions
    from public.amuhon_aozora_author_cohort_work_rights_cache as cache
    join public.amuhon_aozora_author_cohorts as cohort on cohort.person_id = cache.person_id
   where cache.work_id = p_work_id and cache.person_id = cohort.person_id
     and cache.policy_id = p_policy_id and cache.policy_version = p_policy_version
     and cache.policy_sha256 = p_policy_sha256 and cache.facts_sha256 = p_facts_sha256
     and cache.criteria_sha256 = cohort.criteria_sha256
     and cache.classification_runtime = cohort.approved_classification_runtime
     and cohort.review_status = 'approved' and cohort.publication_status = 'published'
     and cohort.approved_by is not null and cohort.approved_at is not null
     and cohort.legal_review_status = 'confirmed' and cohort.legal_reviewed_by is not null
     and cohort.legal_reviewed_at is not null and cohort.published_by is not null and cohort.published_at is not null
      and exists (select 1 from public.amuhon_aozora_author_cohort_assessment_runs as latest_run
        where latest_run.assessment_id = cohort.latest_assessment_id
          and latest_run.classification_runtime = cohort.approved_classification_runtime
          and latest_run.source_criteria_sha256 = cohort.criteria_sha256)
      and exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as latest_work
        where latest_work.assessment_id = cohort.latest_assessment_id and latest_work.work_id = p_work_id
          and latest_work.disposition = 'candidate' and latest_work.facts_sha256 = p_facts_sha256)
     and (
       exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as approved_work
         where approved_work.assessment_id = cohort.approved_assessment_id and approved_work.work_id = p_work_id
           and approved_work.disposition = 'candidate' and approved_work.facts_sha256 = p_facts_sha256)
       or (cohort.automatic_new_works_approved and
         cohort.criteria_definition #>> '{machineRules,automaticNewWorks}' = 'true' and
          not exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as seen_work
            where seen_work.assessment_id = cohort.approved_assessment_id and seen_work.work_id = p_work_id))
     )
     and not exists (select 1 from public.amuhon_aozora_author_cohort_exceptions as exception
       where exception.cohort_id = cohort.cohort_id and exception.work_id = p_work_id and exception.active)
   for share of cache, cohort;
  if not found or (p_require_notice and cohort_permission_conditions is distinct from p_rights_notice) then return false; end if;
  return true;
exception when others then
  return false;
end;
$$;
revoke all on function public._amuhon_aozora_work_in_approved_scope_v1(text, text, text, text, text, boolean, text) from public, anon, authenticated, service_role;

-- Cache only catalog facts independently re-resolved by the server. The
-- underlying decision is not the cache: the scope predicate above always
-- rechecks the active policy, cohort, exception and stop state.
create or replace function public.record_amuhon_aozora_author_cohort_work_facts_v1(p_works jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  item jsonb;
  rights jsonb;
  person_id_value text;
  permission_value text;
  recorded jsonb := '[]'::jsonb;
  work_count integer;
begin
  if jsonb_typeof(p_works) is distinct from 'array' then return jsonb_build_object('ready', false, 'recorded', '[]'::jsonb); end if;
  work_count := jsonb_array_length(p_works);
  if work_count > 100 or work_count < 1 then return jsonb_build_object('ready', false, 'recorded', '[]'::jsonb); end if;
  -- Stable work lock order avoids deadlocks for overlapping multi-work calls.
  for item in select value from jsonb_array_elements(p_works) as entries(value)
    order by value ->> 'id' loop
    rights := item -> 'catalogRights';
    if coalesce(item ->> 'id', '') !~ '^[0-9]{1,12}$' then continue; end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(item ->> 'id', 0));
    if public._amuhon_aozora_author_cohort_work_eligible_v1(item) then
      person_id_value := rights -> 'contributors' -> 0 -> 'personIds' ->> 0;
      select cohort.permission_conditions into permission_value
        from public.amuhon_aozora_author_cohorts as cohort
       where cohort.person_id = person_id_value and cohort.review_status = 'approved'
         and cohort.publication_status = 'published';
      insert into public.amuhon_aozora_author_cohort_work_rights_cache (
        work_id, person_id, policy_id, policy_version, policy_sha256, criteria_sha256,
        classification_runtime, facts_sha256, permission_conditions, catalog_fetched_at, catalog_sha256, observed_at
      ) values (
        item ->> 'id', person_id_value, rights -> 'policy' ->> 'policyId', rights -> 'policy' ->> 'policyVersion',
        rights -> 'policy' ->> 'policySha256', rights -> 'cohortCriteria' ->> 'sha256', rights -> 'classificationRuntime',
        rights ->> 'workFactsSha256', permission_value, (rights ->> 'catalogFetchedAt')::timestamptz,
        rights ->> 'catalogSha256', clock_timestamp()
      ) on conflict (work_id) do update set
        person_id = excluded.person_id, policy_id = excluded.policy_id, policy_version = excluded.policy_version,
        policy_sha256 = excluded.policy_sha256, criteria_sha256 = excluded.criteria_sha256,
        classification_runtime = excluded.classification_runtime, facts_sha256 = excluded.facts_sha256,
        permission_conditions = excluded.permission_conditions, catalog_fetched_at = excluded.catalog_fetched_at,
        catalog_sha256 = excluded.catalog_sha256, observed_at = excluded.observed_at;
      recorded := recorded || jsonb_build_array(jsonb_build_object('workId', item ->> 'id', 'factsSha256', rights ->> 'workFactsSha256'));
    else
      -- A current server-resolved ineligible snapshot invalidates an older
      -- cohort cache. Explicit legacy scopes remain independently checked.
      delete from public.amuhon_aozora_author_cohort_work_rights_cache
       where work_id = item ->> 'id';
    end if;
  end loop;
  return jsonb_build_object('ready', true, 'recorded', recorded);
exception when others then
  return jsonb_build_object('ready', false, 'recorded', '[]'::jsonb);
end;
$$;
revoke all on function public.record_amuhon_aozora_author_cohort_work_facts_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_amuhon_aozora_author_cohort_work_facts_v1(jsonb) to service_role;

create or replace function public.record_amuhon_admin_aozora_author_cohort_assessment_v1(
  p_person_id text, p_actor_user_id uuid, p_assessment jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_aozora_author_cohorts%rowtype;
  item jsonb;
  assessment_id_value uuid;
  work_count integer;
  actual_candidate integer;
  actual_hold integer;
  actual_excluded integer;
  must_recheck boolean;
begin
  if coalesce(p_person_id,'') !~ '^[0-9]{1,12}$' or p_actor_user_id is null or
     jsonb_typeof(p_assessment) is distinct from 'object' or
     p_assessment ->> 'personId' is distinct from p_person_id or
     p_assessment ->> 'schema' is distinct from 'amuhon-aozora-author-cohort-assessment/v1' or
     jsonb_typeof(p_assessment -> 'works') is distinct from 'array' or
     jsonb_typeof(p_assessment -> 'classificationRuntime') is distinct from 'object' then
    return jsonb_build_object('ok',false,'code','assessment_input_invalid');
  end if;
  select * into target from public.amuhon_aozora_author_cohorts where person_id = p_person_id for update;
  if not found or target.review_status = 'rejected' then return jsonb_build_object('ok',false,'code','cohort_not_reviewable'); end if;
  if p_assessment -> 'policy' ->> 'policyId' is distinct from target.policy_id or
     p_assessment -> 'policy' ->> 'policyVersion' is distinct from target.policy_version or
     p_assessment -> 'policy' ->> 'policySha256' is distinct from target.policy_sha256 then
    return jsonb_build_object('ok',false,'code','assessment_policy_mismatch');
  end if;
  work_count := jsonb_array_length(p_assessment -> 'works');
  if work_count > 100000 or work_count <> coalesce((p_assessment -> 'counts' ->> 'works')::integer,-1) then
    return jsonb_build_object('ok',false,'code','assessment_count_invalid');
  end if;
  select count(*) filter (where value ->> 'classification' = 'candidate'),
         count(*) filter (where value ->> 'classification' = 'hold'),
         count(*) filter (where value ->> 'classification' = 'excluded')
    into actual_candidate, actual_hold, actual_excluded
    from jsonb_array_elements(p_assessment -> 'works');
  if actual_candidate <> coalesce((p_assessment -> 'counts' ->> 'candidate')::integer,-1) or
     actual_hold <> coalesce((p_assessment -> 'counts' ->> 'hold')::integer,-1) or
     actual_excluded <> coalesce((p_assessment -> 'counts' ->> 'excluded')::integer,-1) or
     (select count(distinct value ->> 'workId') from jsonb_array_elements(p_assessment -> 'works')) <> work_count then
    return jsonb_build_object('ok',false,'code','assessment_count_mismatch');
  end if;

  insert into public.amuhon_aozora_author_cohort_assessment_runs (
    cohort_id,catalog_fetched_at,catalog_sha256,work_count,candidate_count,hold_count,excluded_count,
    work_assessment_sha256,source_criteria_sha256,classification_runtime,assessed_by
  ) values (
    target.cohort_id,(p_assessment -> 'catalog' ->> 'fetchedAt')::timestamptz,
    p_assessment -> 'catalog' ->> 'sha256',work_count,actual_candidate,actual_hold,actual_excluded,
    p_assessment ->> 'workAssessmentSha256',p_assessment -> 'criteria' ->> 'sha256',
    p_assessment -> 'classificationRuntime',p_actor_user_id
  ) returning assessment_id into assessment_id_value;
  for item in select value from jsonb_array_elements(p_assessment -> 'works') loop
    if coalesce(item ->> 'workId','') !~ '^[0-9]{1,12}$' or
       item ->> 'classification' not in ('candidate','hold','excluded') or
       jsonb_typeof(item -> 'reasonCodes') is distinct from 'array' or
       coalesce(item ->> 'factsSha256','') !~ '^[a-f0-9]{64}$' then
      raise exception 'AUTHOR_COHORT_ASSESSMENT_WORK_INVALID';
    end if;
    insert into public.amuhon_aozora_author_cohort_work_assessments(
      assessment_id,work_id,disposition,reason_codes,facts_sha256
    ) values (assessment_id_value,item ->> 'workId',item ->> 'classification',item -> 'reasonCodes',item ->> 'factsSha256');
  end loop;

  must_recheck := target.review_status = 'approved' and (
    target.approved_classification_runtime is distinct from p_assessment -> 'classificationRuntime' or
    target.criteria_sha256 is distinct from p_assessment -> 'criteria' ->> 'sha256' or
    exists (
      select 1 from public.amuhon_aozora_author_cohort_work_assessments as prior
      where prior.assessment_id = target.approved_assessment_id and prior.disposition = 'candidate'
        and not exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as current
          where current.assessment_id = assessment_id_value and current.work_id = prior.work_id
            and current.disposition = 'candidate' and current.facts_sha256 = prior.facts_sha256)
    )
  );
  update public.amuhon_aozora_author_cohorts set
    latest_assessment_id = assessment_id_value,
    review_status = case when must_recheck then 'under_review' else review_status end,
    publication_status = case when must_recheck then 'suspended' else publication_status end,
    automatic_new_works_approved = case when must_recheck then false else automatic_new_works_approved end,
    updated_at = clock_timestamp()
   where person_id = p_person_id;
  insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
    values (target.cohort_id,'assessment_recorded',p_actor_user_id,jsonb_build_object(
      'assessmentId',assessment_id_value,'workCount',work_count,'candidateCount',actual_candidate,
      'holdCount',actual_hold,'excludedCount',actual_excluded,'requiresReapproval',must_recheck));
  return jsonb_build_object('ok',true,'assessmentId',assessment_id_value,'requiresReapproval',must_recheck,
    'counts',jsonb_build_object('works',work_count,'candidate',actual_candidate,'hold',actual_hold,'excluded',actual_excluded));
exception when others then
  return jsonb_build_object('ok',false,'code','assessment_record_failed');
end;
$$;
revoke all on function public.record_amuhon_admin_aozora_author_cohort_assessment_v1(text,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_amuhon_admin_aozora_author_cohort_assessment_v1(text,uuid,jsonb) to service_role;

create or replace function public.get_amuhon_aozora_author_cohort_sellable_work_facts_v1(p_works jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  item jsonb;
  eligible jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_works) is distinct from 'array' or jsonb_array_length(p_works) > 20000 then
    return jsonb_build_object('ready', false, 'works', '[]'::jsonb);
  end if;
  for item in select value from jsonb_array_elements(p_works) as entries(value)
    order by value ->> 'id' loop
    if public._amuhon_aozora_author_cohort_work_eligible_v1(item) then
      eligible := eligible || jsonb_build_array(jsonb_build_object(
        'workId', item ->> 'id', 'factsSha256', item -> 'catalogRights' ->> 'workFactsSha256'
      ));
    end if;
  end loop;
  return jsonb_build_object('ready', true, 'works', eligible);
exception when others then
  return jsonb_build_object('ready', false, 'works', '[]'::jsonb);
end;
$$;
revoke all on function public.get_amuhon_aozora_author_cohort_sellable_work_facts_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_aozora_author_cohort_sellable_work_facts_v1(jsonb) to service_role;

create or replace function public.check_amuhon_works_commercial_rights_v1(p_works jsonb)
returns jsonb
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  select case when public._amuhon_book_works_rights_approved_v1(p_works, false) then
    jsonb_build_object('approved', true, 'notices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'workId', item.work ->> 'id',
        'sourceSha256', item.work ->> 'sourceSha256',
        'conditions', coalesce(
          (select batch.permission_conditions from public.amuhon_aozora_rights_scope_members as member
            join public.amuhon_aozora_rights_scope_batches as batch on batch.scope_id = member.scope_id
            where member.work_id = item.work ->> 'id' and member.disposition = 'approved'
              and batch.scope_status = 'active'
              and member.facts_sha256 = item.work -> 'catalogRights' ->> 'workFactsSha256'
              and batch.policy_id = item.work -> 'catalogRights' -> 'policy' ->> 'policyId'
              and batch.policy_version = item.work -> 'catalogRights' -> 'policy' ->> 'policyVersion'
              and batch.policy_sha256 = item.work -> 'catalogRights' -> 'policy' ->> 'policySha256'
            order by batch.scope_id desc limit 1),
          (select cache.permission_conditions from public.amuhon_aozora_author_cohort_work_rights_cache as cache
            where cache.work_id = item.work ->> 'id'
              and cache.facts_sha256 = item.work -> 'catalogRights' ->> 'workFactsSha256'
              and cache.policy_id = item.work -> 'catalogRights' -> 'policy' ->> 'policyId'
              and cache.policy_version = item.work -> 'catalogRights' -> 'policy' ->> 'policyVersion'
              and cache.policy_sha256 = item.work -> 'catalogRights' -> 'policy' ->> 'policySha256'
            limit 1),
          (select rights.permission_conditions from public.amuhon_work_commercial_rights as rights
            where rights.work_id = item.work ->> 'id'
              and rights.xhtml_url = item.work ->> 'xhtmlUrl' and rights.source_sha256 = item.work ->> 'sourceSha256'
              and rights.title = item.work ->> 'title' and rights.author = item.work ->> 'author'
              and rights.card_url = item.work ->> 'cardUrl' and rights.text_url = item.work ->> 'textUrl'
              and rights.catalog_contributors = item.work -> 'contributors'
              and rights.catalog_source_metadata = item.work -> 'sourceMetadata' and rights.status = 'A'
            limit 1)
        )
      ) order by item.ordinality)
      from jsonb_array_elements(p_works) with ordinality as item(work, ordinality)
    ), '[]'::jsonb))
    else jsonb_build_object('approved', false, 'notices', '[]'::jsonb)
  end;
$$;
revoke all on function public.check_amuhon_works_commercial_rights_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.check_amuhon_works_commercial_rights_v1(jsonb) to service_role;

create or replace function public.set_amuhon_admin_aozora_author_cohort_lifecycle_v1(
  p_person_id text, p_action text, p_actor_user_id uuid,
  p_reason text default null, p_approval_basis text default null, p_legal_review_evidence text default null,
  p_automatic_new_works_approved boolean default false,
  p_criteria_definition jsonb default null, p_criteria_sha256 text default null,
  p_classification_runtime jsonb default null,
  p_policy_id text default null, p_policy_version text default null, p_policy_sha256 text default null,
  p_permission_conditions text default null,
  p_work_id text default null, p_disposition text default null, p_exception_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  target public.amuhon_aozora_author_cohorts%rowtype;
  exception_row public.amuhon_aozora_author_cohort_exceptions%rowtype;
  exception_work_id text;
  event_value jsonb;
  new_review text;
  new_publication text;
begin
  if coalesce(p_person_id, '') !~ '^[0-9]{1,12}$' or p_actor_user_id is null or
     p_action not in ('start_review','approve','publish','suspend','resume','reject','add_exception','revoke_exception') then
    return jsonb_build_object('ok', false, 'code', 'input_invalid');
  end if;
  -- Global lock order for work-level rights changes is work advisory lock,
  -- followed by cohort/exception row locks. The PDF finalizer uses the same
  -- work-before-cohort order, preventing an exception update deadlock.
  if p_action = 'add_exception' then
    if coalesce(p_work_id,'') !~ '^[0-9]{1,12}$' then
      return jsonb_build_object('ok', false, 'code', 'exception_input_invalid');
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_work_id, 0));
  elsif p_action = 'revoke_exception' then
    if p_exception_id is null then return jsonb_build_object('ok', false, 'code', 'exception_revoke_invalid'); end if;
    select exception.work_id into exception_work_id
      from public.amuhon_aozora_author_cohort_exceptions as exception
      join public.amuhon_aozora_author_cohorts as owner on owner.cohort_id = exception.cohort_id
     where exception.exception_id = p_exception_id and owner.person_id = p_person_id and exception.active;
    if not found then return jsonb_build_object('ok', false, 'code', 'active_exception_not_found'); end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(exception_work_id, 0));
  end if;
  select * into target from public.amuhon_aozora_author_cohorts where person_id = p_person_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'cohort_not_found'); end if;

  if p_action = 'start_review' then
    if target.review_status <> 'candidate' then return jsonb_build_object('ok', false, 'code', 'transition_invalid'); end if;
    update public.amuhon_aozora_author_cohorts set review_status = 'under_review', updated_at = clock_timestamp()
      where person_id = p_person_id;
    event_value := jsonb_build_object('from','candidate','to','under_review');
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'review_started',p_actor_user_id,event_value);
  elsif p_action = 'approve' then
    if target.review_status <> 'under_review' or p_criteria_definition is null or
       p_criteria_definition ->> 'status' is distinct from 'active' or
       coalesce(p_criteria_sha256,'') !~ '^[a-f0-9]{64}$' or
       coalesce(p_criteria_definition ->> 'version','') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' or
       p_criteria_definition ->> 'schema' is distinct from 'amuhon-aozora-author-cohort-criteria/v1' or
       p_policy_id is distinct from target.policy_id or p_policy_version is distinct from target.policy_version or
       p_policy_sha256 is distinct from target.policy_sha256 or
       p_criteria_definition #> '{machineRules,requiredWorkCopyrightFlags}' is distinct from '["なし"]'::jsonb or
       p_criteria_definition #> '{machineRules,requiredPersonCopyrightFlags}' is distinct from '["なし"]'::jsonb or
       p_criteria_definition #>> '{machineRules,initialScope}' is distinct from 'single-person-single-author-only' or
       p_criteria_definition #> '{machineRules,allowTranslations}' is distinct from 'false'::jsonb or
       p_criteria_definition #> '{machineRules,allowAdaptations}' is distinct from 'false'::jsonb or
       p_criteria_definition #> '{machineRules,allowJointAuthorship}' is distinct from 'false'::jsonb or
       p_criteria_definition #>> '{machineRules,unknownOrConflictingFacts}' is distinct from 'hold' or
       p_criteria_definition #>> '{machineRules,copyrightPresent}' is distinct from 'exclude' or
       jsonb_typeof(p_classification_runtime) is distinct from 'object' or
       length(btrim(coalesce(p_approval_basis,''))) not between 1 and 4000 or
       length(btrim(coalesce(p_legal_review_evidence,''))) not between 1 and 4000 or
       length(btrim(coalesce(p_permission_conditions,''))) not between 1 and 1000 then
      return jsonb_build_object('ok', false, 'code', 'approval_input_invalid');
    end if;
    if not exists (select 1 from public.amuhon_aozora_rights_policy_registry as policy
      where policy.policy_id = target.policy_id and policy.policy_version = target.policy_version
        and policy.definition_sha256 = target.policy_sha256 and policy.policy_status = 'active'
        and policy.legal_review_status = 'confirmed' and policy.approved_by is not null and policy.approved_at is not null
        and policy.legal_reviewed_by is not null and policy.legal_reviewed_at is not null
        and length(btrim(coalesce(policy.legal_review_evidence,''))) > 0) then
      return jsonb_build_object('ok', false, 'code', 'common_policy_not_approved');
    end if;
    if p_classification_runtime is distinct from (
      select run.classification_runtime from public.amuhon_aozora_author_cohort_assessment_runs as run
       where run.assessment_id = target.latest_assessment_id
    ) then return jsonb_build_object('ok', false, 'code', 'assessment_runtime_stale'); end if;
    if p_criteria_sha256 is distinct from (
      select run.source_criteria_sha256 from public.amuhon_aozora_author_cohort_assessment_runs as run
       where run.assessment_id = target.latest_assessment_id
    ) then return jsonb_build_object('ok', false, 'code', 'assessment_criteria_stale'); end if;
    if not exists (select 1 from public.amuhon_aozora_author_cohort_assessment_runs as run
      where run.assessment_id = target.latest_assessment_id) then
      return jsonb_build_object('ok', false, 'code', 'assessment_missing');
    end if;
    update public.amuhon_aozora_author_cohorts set
      review_status = 'approved', criteria_version = p_criteria_definition ->> 'version',
      criteria_sha256 = p_criteria_sha256, criteria_definition = p_criteria_definition,
      approved_assessment_id = target.latest_assessment_id, approved_classification_runtime = p_classification_runtime,
      approved_by = p_actor_user_id, approved_at = clock_timestamp(), approval_basis = btrim(p_approval_basis),
      legal_review_status = 'confirmed', legal_reviewed_by = p_actor_user_id, legal_reviewed_at = clock_timestamp(),
      legal_review_evidence = btrim(p_legal_review_evidence), permission_conditions = btrim(p_permission_conditions),
      automatic_new_works_approved = false, updated_at = clock_timestamp()
     where person_id = p_person_id;
    event_value := jsonb_build_object('criteriaVersion',p_criteria_definition ->> 'version',
      'criteriaSha256',p_criteria_sha256,'policyId',target.policy_id,'policyVersion',target.policy_version,
      'assessmentId',target.latest_assessment_id,'automaticNewWorksApproved',false);
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'approved',p_actor_user_id,event_value);
  elsif p_action = 'publish' then
    if target.review_status <> 'approved' or target.publication_status <> 'unpublished' or
       target.approved_assessment_id is null or target.approved_classification_runtime is null or
       target.criteria_definition ->> 'status' is distinct from 'active' or
       target.criteria_sha256 is distinct from (select run.source_criteria_sha256
         from public.amuhon_aozora_author_cohort_assessment_runs as run
         where run.assessment_id = target.approved_assessment_id) or
       target.approved_classification_runtime is distinct from (select run.classification_runtime
         from public.amuhon_aozora_author_cohort_assessment_runs as run
         where run.assessment_id = target.latest_assessment_id) then
      return jsonb_build_object('ok', false, 'code', 'cohort_not_ready');
    end if;
    if not exists (select 1 from public.amuhon_aozora_rights_policy_registry as policy
      where policy.policy_id = target.policy_id and policy.policy_version = target.policy_version
        and policy.definition_sha256 = target.policy_sha256 and policy.policy_status = 'active'
        and policy.legal_review_status = 'confirmed') then
      return jsonb_build_object('ok', false, 'code', 'common_policy_not_approved');
    end if;
    if p_automatic_new_works_approved and target.criteria_definition #>> '{machineRules,automaticNewWorks}' is distinct from 'true' then
      return jsonb_build_object('ok', false, 'code', 'automatic_scope_not_approved');
    end if;
    update public.amuhon_aozora_author_cohorts set publication_status = 'published',
      published_by = p_actor_user_id, published_at = clock_timestamp(),
      automatic_new_works_approved = p_automatic_new_works_approved, updated_at = clock_timestamp()
      where person_id = p_person_id;
    event_value := jsonb_build_object('publishedAssessmentId',target.latest_assessment_id,
      'candidateCount',(select count(*) from public.amuhon_aozora_author_cohort_work_assessments as work
        where work.assessment_id = target.latest_assessment_id and work.disposition = 'candidate'),
      'automaticNewWorksApproved',p_automatic_new_works_approved);
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'published',p_actor_user_id,event_value);
  elsif p_action = 'suspend' then
    if target.review_status = 'rejected' or target.review_status = 'suspended' or
       length(btrim(coalesce(p_reason,''))) not between 1 and 4000 then
      return jsonb_build_object('ok', false, 'code', 'suspension_input_invalid');
    end if;
    update public.amuhon_aozora_author_cohorts set review_status = 'suspended', publication_status = 'suspended',
      suspension_reason = btrim(p_reason), automatic_new_works_approved = false, updated_at = clock_timestamp()
      where person_id = p_person_id;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'suspended',p_actor_user_id,jsonb_build_object('reason',btrim(p_reason)));
  elsif p_action = 'resume' then
    if target.review_status <> 'suspended' and target.publication_status <> 'suspended' then
      return jsonb_build_object('ok', false, 'code', 'cohort_not_suspended');
    end if;
    if length(btrim(coalesce(p_reason,''))) not between 1 and 4000 then return jsonb_build_object('ok', false, 'code', 'resume_reason_required'); end if;
    update public.amuhon_aozora_author_cohorts set review_status = 'under_review', publication_status = 'unpublished',
      approved_by = null, approved_at = null, approval_basis = null, legal_review_status = 'unconfirmed',
      legal_reviewed_by = null, legal_reviewed_at = null, legal_review_evidence = null,
      approved_assessment_id = null, approved_classification_runtime = null, permission_conditions = null,
      published_by = null, published_at = null, automatic_new_works_approved = false,
      suspension_reason = null, updated_at = clock_timestamp() where person_id = p_person_id;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'resumed',p_actor_user_id,jsonb_build_object('reason',btrim(p_reason),'requiresReapproval',true));
  elsif p_action = 'reject' then
    if target.review_status not in ('candidate','under_review') or length(btrim(coalesce(p_reason,''))) not between 1 and 4000 then
      return jsonb_build_object('ok', false, 'code', 'rejection_input_invalid');
    end if;
    update public.amuhon_aozora_author_cohorts set review_status = 'rejected', publication_status = 'unpublished',
      automatic_new_works_approved = false, suspension_reason = btrim(p_reason), updated_at = clock_timestamp()
      where person_id = p_person_id;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'rejected',p_actor_user_id,jsonb_build_object('reason',btrim(p_reason)));
  elsif p_action = 'add_exception' then
    if coalesce(p_work_id,'') !~ '^[0-9]{1,12}$' or p_disposition not in ('hold','excluded','stopped') or
       length(btrim(coalesce(p_reason,''))) not between 1 and 4000 or
       not exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as work
        where work.assessment_id = target.latest_assessment_id and work.work_id = p_work_id) then
      return jsonb_build_object('ok', false, 'code', 'exception_input_invalid');
    end if;
    insert into public.amuhon_aozora_author_cohort_exceptions(cohort_id,work_id,disposition,reason,recorded_by)
      values (target.cohort_id,p_work_id,p_disposition,btrim(p_reason),p_actor_user_id)
      returning * into exception_row;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'exception_added',p_actor_user_id,jsonb_build_object('exceptionId',exception_row.exception_id,
        'workId',p_work_id,'disposition',p_disposition,'reason',btrim(p_reason)));
  elsif p_action = 'revoke_exception' then
    if p_exception_id is null or length(btrim(coalesce(p_reason,''))) not between 1 and 4000 then
      return jsonb_build_object('ok', false, 'code', 'exception_revoke_invalid');
    end if;
    select * into exception_row from public.amuhon_aozora_author_cohort_exceptions as exception
      where exception.exception_id = p_exception_id and exception.cohort_id = target.cohort_id and exception.active for update;
    if not found then return jsonb_build_object('ok', false, 'code', 'active_exception_not_found'); end if;
    if exception_row.work_id is distinct from exception_work_id then
      return jsonb_build_object('ok', false, 'code', 'active_exception_changed');
    end if;
    update public.amuhon_aozora_author_cohort_exceptions set active = false, revoked_by = p_actor_user_id,
      revoked_at = clock_timestamp(), revoke_reason = btrim(p_reason) where exception_id = p_exception_id;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id,event_type,actor_user_id,event_data)
      values (target.cohort_id,'exception_revoked',p_actor_user_id,jsonb_build_object('exceptionId',p_exception_id,
        'workId',exception_row.work_id,'reason',btrim(p_reason)));
  end if;

  select * into target from public.amuhon_aozora_author_cohorts where person_id = p_person_id;
  return jsonb_build_object('ok',true,'cohort',jsonb_build_object('personId',target.person_id,
    'reviewStatus',target.review_status,'publicationStatus',target.publication_status,
    'automaticNewWorksApproved',target.automatic_new_works_approved));
exception when unique_violation then
  return jsonb_build_object('ok',false,'code','active_exception_exists');
when others then
  return jsonb_build_object('ok',false,'code','cohort_action_failed');
end;
$$;
revoke all on function public.set_amuhon_admin_aozora_author_cohort_lifecycle_v1(text,text,uuid,text,text,text,boolean,jsonb,text,jsonb,text,text,text,text,text,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_amuhon_admin_aozora_author_cohort_lifecycle_v1(text,text,uuid,text,text,text,boolean,jsonb,text,jsonb,text,text,text,text,text,text,uuid) to service_role;

-- Include the source criteria digest in the existing admin list response so
-- stale assessments are visibly blocked before an operator starts approval.
create or replace function public.get_amuhon_admin_aozora_author_cohorts_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('cohorts', coalesce(jsonb_agg(row_value order by created_at desc), '[]'::jsonb))
  from (
    select cohort.created_at,
      jsonb_build_object(
        'cohortId', cohort.cohort_id, 'personId', cohort.person_id, 'officialName', cohort.official_name,
        'aliases', cohort.search_aliases, 'readings', cohort.readings, 'reviewStatus', cohort.review_status,
        'publicationStatus', cohort.publication_status, 'policyId', cohort.policy_id, 'policyVersion', cohort.policy_version,
        'policySha256', cohort.policy_sha256, 'criteriaVersion', cohort.criteria_version,
        'criteriaSha256', cohort.criteria_sha256, 'automaticNewWorksApproved', cohort.automatic_new_works_approved,
        'createdAt', cohort.created_at, 'updatedAt', cohort.updated_at,
        'latestAssessment', case when run.assessment_id is null then null else jsonb_build_object(
          'assessmentId', run.assessment_id, 'catalogFetchedAt', run.catalog_fetched_at,
          'catalogSha256', run.catalog_sha256, 'workCount', run.work_count,
          'candidateCount', run.candidate_count, 'holdCount', run.hold_count, 'excludedCount', run.excluded_count,
          'workAssessmentSha256', run.work_assessment_sha256, 'classificationRuntime', run.classification_runtime,
          'sourceCriteriaSha256', run.source_criteria_sha256, 'assessedAt', run.assessed_at
        ) end,
        'auditState', jsonb_build_object(
          'approvedBy', cohort.approved_by, 'approvedAt', cohort.approved_at,
          'legalReviewStatus', cohort.legal_review_status, 'legalReviewedBy', cohort.legal_reviewed_by,
          'legalReviewedAt', cohort.legal_reviewed_at, 'publishedBy', cohort.published_by,
          'publishedAt', cohort.published_at, 'suspensionReason', cohort.suspension_reason
        )
      ) as row_value
    from public.amuhon_aozora_author_cohorts as cohort
    left join public.amuhon_aozora_author_cohort_assessment_runs as run
      on run.assessment_id = cohort.latest_assessment_id
    order by cohort.created_at desc
    limit 1000
  ) as rows;
$$;
revoke all on function public.get_amuhon_admin_aozora_author_cohorts_v1() from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_admin_aozora_author_cohorts_v1() to service_role;

create or replace function public.get_amuhon_admin_aozora_author_cohort_audit_v1(p_person_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  result jsonb;
begin
  if coalesce(p_person_id,'') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ready',false); end if;
  select jsonb_build_object('ready',true,'cohort',jsonb_build_object(
    'personId',cohort.person_id,'officialName',cohort.official_name,'reviewStatus',cohort.review_status,
    'publicationStatus',cohort.publication_status,'approvalBasis',cohort.approval_basis,
    'approvedBy',cohort.approved_by,'approvedAt',cohort.approved_at,
    'legalReviewStatus',cohort.legal_review_status,'legalReviewedBy',cohort.legal_reviewed_by,
    'legalReviewedAt',cohort.legal_reviewed_at,'legalReviewEvidence',cohort.legal_review_evidence,
    'publishedBy',cohort.published_by,'publishedAt',cohort.published_at,
    'automaticNewWorksApproved',cohort.automatic_new_works_approved,
    'criteriaVersion',cohort.criteria_version,'criteriaSha256',cohort.criteria_sha256,
    'criteriaDefinition',cohort.criteria_definition,'permissionConditions',cohort.permission_conditions,
    'suspensionReason',cohort.suspension_reason,
    'latestAssessmentId',cohort.latest_assessment_id,'approvedAssessmentId',cohort.approved_assessment_id,
    'candidateCount',run.candidate_count,'holdCount',run.hold_count,'excludedCount',run.excluded_count,
    'eligibleCandidateCount',case when cohort.review_status = 'approved' and cohort.publication_status in ('unpublished','published')
      and cohort.legal_review_status = 'confirmed' and cohort.approved_assessment_id is not null
      and cohort.approved_classification_runtime = run.classification_runtime
      and cohort.criteria_sha256 = run.source_criteria_sha256
      and cohort.criteria_definition ->> 'status' = 'active'
      and exists (select 1 from public.amuhon_aozora_rights_policy_registry as policy
        where policy.policy_id = cohort.policy_id and policy.policy_version = cohort.policy_version
          and policy.definition_sha256 = cohort.policy_sha256 and policy.policy_status = 'active'
          and policy.legal_review_status = 'confirmed')
      then (select count(*)::integer from public.amuhon_aozora_author_cohort_work_assessments as work
        where work.assessment_id = cohort.latest_assessment_id and work.disposition = 'candidate'
          and (exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as approved_work
            where approved_work.assessment_id = cohort.approved_assessment_id and approved_work.work_id = work.work_id
              and approved_work.disposition = 'candidate' and approved_work.facts_sha256 = work.facts_sha256)
            or (cohort.automatic_new_works_approved and
              cohort.criteria_definition #>> '{machineRules,automaticNewWorks}' = 'true' and
              not exists (select 1 from public.amuhon_aozora_author_cohort_work_assessments as reviewed_work
                where reviewed_work.assessment_id = cohort.approved_assessment_id and reviewed_work.work_id = work.work_id)))
          and not exists (select 1 from public.amuhon_aozora_author_cohort_exceptions as exception
            where exception.cohort_id = cohort.cohort_id and exception.work_id = work.work_id and exception.active)
          and not public._amuhon_work_rights_manual_stop_active_v1(work.work_id))
      else 0 end,
    'classificationRuntime',run.classification_runtime,
    'latestSourceCriteriaSha256',run.source_criteria_sha256),
    'exceptions',coalesce((select jsonb_agg(jsonb_build_object('exceptionId',exception.exception_id,
      'workId',exception.work_id,'disposition',exception.disposition,'reason',exception.reason,
      'active',exception.active,'recordedBy',exception.recorded_by,'recordedAt',exception.recorded_at,
      'revokedBy',exception.revoked_by,'revokedAt',exception.revoked_at,'revokeReason',exception.revoke_reason)
      order by exception.recorded_at desc) from public.amuhon_aozora_author_cohort_exceptions as exception
      where exception.cohort_id = cohort.cohort_id),'[]'::jsonb),
    'events',coalesce((select jsonb_agg(jsonb_build_object('eventId',event.event_id,'eventType',event.event_type,
      'actorUserId',event.actor_user_id,'eventData',event.event_data,'occurredAt',event.occurred_at)
      order by event.occurred_at desc) from (select * from public.amuhon_aozora_author_cohort_events
      where cohort_id = cohort.cohort_id order by occurred_at desc limit 200) as event),'[]'::jsonb))
    into result
    from public.amuhon_aozora_author_cohorts as cohort
    left join public.amuhon_aozora_author_cohort_assessment_runs as run on run.assessment_id = cohort.latest_assessment_id
   where cohort.person_id = p_person_id;
  return coalesce(result,jsonb_build_object('ready',false));
exception when others then return jsonb_build_object('ready',false); end;
$$;
revoke all on function public.get_amuhon_admin_aozora_author_cohort_audit_v1(text) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_admin_aozora_author_cohort_audit_v1(text) to service_role;

comment on table public.amuhon_aozora_author_cohort_work_rights_cache is
  'Server-resolved catalog facts cache only. Every use rechecks active policy, published cohort, approved assessment/runtime, exceptions and manual stops.';
comment on function public.set_amuhon_admin_aozora_author_cohort_lifecycle_v1(text,text,uuid,text,text,text,boolean,jsonb,text,jsonb,text,text,text,text,text,text,uuid) is
  'Audited lifecycle transitions. Common policy must already be active and legally confirmed before a cohort can be approved or published.';

notify pgrst, 'reload schema';
commit;
