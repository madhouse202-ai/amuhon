begin;

do $dependency_check$
begin
  if to_regclass('public.amuhon_aozora_rights_policy_registry') is null then
    raise exception 'AUTHOR_COHORT_BASE_POLICY_MIGRATION_REQUIRED';
  end if;
end;
$dependency_check$;

-- Candidate cohort records are deliberately separate from the saleable-work
-- scope. Registration stores research results only and never grants a work
-- approval or changes the existing rights gate.
create table if not exists public.amuhon_aozora_author_cohorts (
  cohort_id uuid primary key default gen_random_uuid(),
  person_id text not null unique check (person_id ~ '^[0-9]{1,12}$'),
  official_name text not null check (length(btrim(official_name)) between 1 and 300),
  search_aliases jsonb not null default '[]'::jsonb check (jsonb_typeof(search_aliases) = 'array'),
  readings jsonb not null default '[]'::jsonb check (jsonb_typeof(readings) = 'array'),
  review_status text not null default 'candidate' check (review_status in ('candidate', 'under_review', 'approved', 'suspended', 'rejected')),
  publication_status text not null default 'unpublished' check (publication_status in ('unpublished', 'published', 'suspended')),
  policy_id text not null,
  policy_version text not null,
  policy_sha256 text not null check (policy_sha256 ~ '^[a-f0-9]{64}$'),
  criteria_version text not null check (criteria_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  criteria_sha256 text not null check (criteria_sha256 ~ '^[a-f0-9]{64}$'),
  criteria_definition jsonb not null check (jsonb_typeof(criteria_definition) = 'object'),
  automatic_new_works_approved boolean not null default false,
  latest_assessment_id uuid,
  approved_by uuid,
  approved_at timestamptz,
  approval_basis text,
  legal_review_status text not null default 'unconfirmed' check (legal_review_status in ('unconfirmed', 'confirmed')),
  legal_reviewed_by uuid,
  legal_reviewed_at timestamptz,
  legal_review_evidence text,
  published_by uuid,
  published_at timestamptz,
  suspension_reason text,
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (policy_id, policy_version)
    references public.amuhon_aozora_rights_policy_registry(policy_id, policy_version) on delete restrict,
  constraint amuhon_author_cohort_approval_complete check (
    review_status <> 'approved' or (
      approved_by is not null and approved_at is not null and length(btrim(coalesce(approval_basis, ''))) between 1 and 4000 and
      legal_review_status = 'confirmed' and legal_reviewed_by is not null and legal_reviewed_at is not null and
      length(btrim(coalesce(legal_review_evidence, ''))) between 1 and 4000
    )
  ),
  constraint amuhon_author_cohort_publication_complete check (
    publication_status <> 'published' or (
      review_status = 'approved' and published_by is not null and published_at is not null
    )
  ),
  constraint amuhon_author_cohort_auto_add_requires_publication check (
    not automatic_new_works_approved or (review_status = 'approved' and publication_status = 'published')
  ),
  constraint amuhon_author_cohort_candidate_has_no_approval check (
    review_status <> 'candidate' or (
      approved_by is null and approved_at is null and approval_basis is null and
      legal_review_status = 'unconfirmed' and legal_reviewed_by is null and legal_reviewed_at is null and
      legal_review_evidence is null and publication_status = 'unpublished' and published_by is null and published_at is null and
      automatic_new_works_approved = false
    )
  )
);

create table if not exists public.amuhon_aozora_author_cohort_assessment_runs (
  assessment_id uuid primary key default gen_random_uuid(),
  cohort_id uuid not null references public.amuhon_aozora_author_cohorts(cohort_id) on delete restrict,
  catalog_fetched_at timestamptz not null,
  catalog_sha256 text not null check (catalog_sha256 ~ '^[a-f0-9]{64}$'),
  work_count integer not null check (work_count between 0 and 100000),
  candidate_count integer not null check (candidate_count between 0 and 100000),
  hold_count integer not null check (hold_count between 0 and 100000),
  excluded_count integer not null check (excluded_count between 0 and 100000),
  work_assessment_sha256 text not null check (work_assessment_sha256 ~ '^[a-f0-9]{64}$'),
  source_criteria_sha256 text not null check (source_criteria_sha256 ~ '^[a-f0-9]{64}$'),
  classification_runtime jsonb not null check (
    jsonb_typeof(classification_runtime) = 'object' and
    coalesce(classification_runtime ->> 'schema', '') = 'amuhon-aozora-classification-runtime/v1' and
    coalesce(classification_runtime ->> 'commercialRightsClassifierVersion', '') ~ '^[0-9]+\.[0-9]+\.[0-9]+$' and
    coalesce(classification_runtime ->> 'rightsReviewClassifierVersion', '') ~ '^[0-9]+\.[0-9]+\.[0-9]+$' and
    coalesce(classification_runtime ->> 'urlValidationVersion', '') ~ '^[0-9]+\.[0-9]+\.[0-9]+$' and
    coalesce(classification_runtime ->> 'rulesSha256', '') ~ '^[a-f0-9]{64}$'
  ),
  assessed_by uuid not null,
  assessed_at timestamptz not null default clock_timestamp(),
  constraint amuhon_author_cohort_assessment_counts check (work_count = candidate_count + hold_count + excluded_count)
);
alter table public.amuhon_aozora_author_cohorts
  add constraint amuhon_author_cohort_latest_assessment_fk
  foreign key (latest_assessment_id) references public.amuhon_aozora_author_cohort_assessment_runs(assessment_id) on delete restrict;

create table if not exists public.amuhon_aozora_author_cohort_work_assessments (
  assessment_id uuid not null references public.amuhon_aozora_author_cohort_assessment_runs(assessment_id) on delete restrict,
  work_id text not null check (work_id ~ '^[0-9]{1,12}$'),
  disposition text not null check (disposition in ('candidate', 'hold', 'excluded')),
  reason_codes jsonb not null check (jsonb_typeof(reason_codes) = 'array'),
  facts_sha256 text not null check (facts_sha256 ~ '^[a-f0-9]{64}$'),
  primary key (assessment_id, work_id)
);
create index if not exists amuhon_author_cohort_work_id_idx
  on public.amuhon_aozora_author_cohort_work_assessments(work_id, assessment_id desc);

create table if not exists public.amuhon_aozora_author_cohort_exceptions (
  exception_id uuid primary key default gen_random_uuid(),
  cohort_id uuid not null references public.amuhon_aozora_author_cohorts(cohort_id) on delete restrict,
  work_id text not null check (work_id ~ '^[0-9]{1,12}$'),
  disposition text not null check (disposition in ('hold', 'excluded', 'stopped')),
  reason text not null check (length(btrim(reason)) between 1 and 4000),
  active boolean not null default true,
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason text,
  constraint amuhon_author_cohort_exception_revocation_complete check (
    (revoked_at is null and revoked_by is null and revoke_reason is null) or
    (revoked_at is not null and revoked_by is not null and length(btrim(coalesce(revoke_reason, ''))) between 1 and 4000 and active = false)
  )
);
create unique index if not exists amuhon_author_cohort_one_active_work_exception
  on public.amuhon_aozora_author_cohort_exceptions(cohort_id, work_id) where active;

create table if not exists public.amuhon_aozora_author_cohort_events (
  event_id uuid primary key default gen_random_uuid(),
  cohort_id uuid not null references public.amuhon_aozora_author_cohorts(cohort_id) on delete restrict,
  event_type text not null check (event_type in ('candidate_registered', 'assessment_recorded', 'review_started', 'approved', 'published', 'suspended', 'resumed', 'rejected', 'exception_added', 'exception_revoked')),
  actor_user_id uuid not null,
  event_data jsonb not null check (jsonb_typeof(event_data) = 'object'),
  occurred_at timestamptz not null default clock_timestamp()
);

create or replace function public._amuhon_reject_author_cohort_audit_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'AUTHOR_COHORT_AUDIT_IMMUTABLE';
end;
$$;
revoke all on function public._amuhon_reject_author_cohort_audit_mutation_v1() from public, anon, authenticated, service_role;
create trigger amuhon_author_cohort_events_immutable
  before update or delete on public.amuhon_aozora_author_cohort_events
  for each row execute function public._amuhon_reject_author_cohort_audit_mutation_v1();
create trigger amuhon_author_cohort_assessments_immutable
  before update or delete on public.amuhon_aozora_author_cohort_assessment_runs
  for each row execute function public._amuhon_reject_author_cohort_audit_mutation_v1();
create trigger amuhon_author_cohort_work_assessments_immutable
  before update or delete on public.amuhon_aozora_author_cohort_work_assessments
  for each row execute function public._amuhon_reject_author_cohort_audit_mutation_v1();

alter table public.amuhon_aozora_author_cohorts enable row level security;
alter table public.amuhon_aozora_author_cohort_assessment_runs enable row level security;
alter table public.amuhon_aozora_author_cohort_work_assessments enable row level security;
alter table public.amuhon_aozora_author_cohort_exceptions enable row level security;
alter table public.amuhon_aozora_author_cohort_events enable row level security;
revoke all on public.amuhon_aozora_author_cohorts from public, anon, authenticated, service_role;
revoke all on public.amuhon_aozora_author_cohort_assessment_runs from public, anon, authenticated, service_role;
revoke all on public.amuhon_aozora_author_cohort_work_assessments from public, anon, authenticated, service_role;
revoke all on public.amuhon_aozora_author_cohort_exceptions from public, anon, authenticated, service_role;
revoke all on public.amuhon_aozora_author_cohort_events from public, anon, authenticated, service_role;

create or replace function public.register_amuhon_aozora_author_cohort_candidates_v1(
  p_actor_user_id uuid,
  p_candidates jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  item jsonb;
  assessment_item jsonb;
  candidate_count integer;
  assessment_id_value uuid;
  cohort_id_value uuid;
  inserted_ids jsonb := '[]'::jsonb;
  actual_candidates integer;
  actual_holds integer;
  actual_excluded integer;
  actual_work_count integer;
begin
  if p_actor_user_id is null or jsonb_typeof(p_candidates) is distinct from 'array' or
     jsonb_array_length(p_candidates) < 1 or jsonb_array_length(p_candidates) > 30 then
    raise exception 'AUTHOR_COHORT_INPUT_INVALID';
  end if;

  for item in select value from jsonb_array_elements(p_candidates) loop
    if jsonb_typeof(item) is distinct from 'object' or
       coalesce(item ->> 'schema', '') <> 'amuhon-aozora-author-cohort-assessment/v1' or
       coalesce(item ->> 'personId', '') !~ '^[0-9]{1,12}$' or
       nullif(btrim(item ->> 'officialName'), '') is null or length(item ->> 'officialName') > 300 or
       jsonb_typeof(item -> 'aliases') is distinct from 'array' or jsonb_typeof(item -> 'readings') is distinct from 'array' or
       item ->> 'reviewStatus' is distinct from 'candidate' or item ->> 'publicationStatus' is distinct from 'unpublished' or
       item -> 'approvedBy' is distinct from 'null'::jsonb or item -> 'approvedAt' is distinct from 'null'::jsonb or
       item ->> 'legalReviewStatus' is distinct from 'unconfirmed' or item -> 'legalReviewedBy' is distinct from 'null'::jsonb or
       item -> 'legalReviewedAt' is distinct from 'null'::jsonb or item -> 'publishedBy' is distinct from 'null'::jsonb or
       item -> 'publishedAt' is distinct from 'null'::jsonb or
       jsonb_typeof(item -> 'policy') is distinct from 'object' or
       jsonb_typeof(item -> 'criteria') is distinct from 'object' or
       jsonb_typeof(item -> 'classificationRuntime') is distinct from 'object' or
       item -> 'classificationRuntime' ->> 'schema' is distinct from 'amuhon-aozora-classification-runtime/v1' or
       coalesce(item -> 'classificationRuntime' ->> 'commercialRightsClassifierVersion', '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' or
       coalesce(item -> 'classificationRuntime' ->> 'rightsReviewClassifierVersion', '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' or
       coalesce(item -> 'classificationRuntime' ->> 'urlValidationVersion', '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' or
       coalesce(item -> 'classificationRuntime' ->> 'rulesSha256', '') !~ '^[a-f0-9]{64}$' or
       jsonb_typeof(item -> 'catalog') is distinct from 'object' or
       jsonb_typeof(item -> 'counts') is distinct from 'object' or
       jsonb_typeof(item -> 'works') is distinct from 'array' or
       coalesce(item -> 'criteria' ->> 'sha256', '') !~ '^[a-f0-9]{64}$' or
       item -> 'criteria' ->> 'version' is distinct from item -> 'criteria' -> 'definition' ->> 'version' or
       item -> 'criteria' -> 'definition' ->> 'schema' is distinct from 'amuhon-aozora-author-cohort-criteria/v1' or
       item -> 'criteria' -> 'definition' ->> 'status' is distinct from 'draft' or
       coalesce(item -> 'catalog' ->> 'sha256', '') !~ '^[a-f0-9]{64}$' or
       coalesce(item ->> 'workAssessmentSha256', '') !~ '^[a-f0-9]{64}$' or
       coalesce(item -> 'policy' ->> 'policyId', '') !~ '^[A-Z0-9][A-Z0-9_-]{2,99}$' or
       coalesce(item -> 'policy' ->> 'policyVersion', '') !~ '^[0-9]+\.[0-9]+\.[0-9]+$' or
       coalesce(item -> 'policy' ->> 'policySha256', '') !~ '^[a-f0-9]{64}$' then
      raise exception 'AUTHOR_COHORT_CANDIDATE_INVALID';
    end if;

    if not exists (
      select 1 from public.amuhon_aozora_rights_policy_registry as policy
      where policy.policy_id = item -> 'policy' ->> 'policyId'
        and policy.policy_version = item -> 'policy' ->> 'policyVersion'
        and policy.definition_sha256 = item -> 'policy' ->> 'policySha256'
    ) then
      raise exception 'AUTHOR_COHORT_POLICY_BINDING_UNKNOWN';
    end if;

    candidate_count := jsonb_array_length(item -> 'works');
    if candidate_count > 100000 or
       coalesce((item -> 'counts' ->> 'works')::integer, -1) <> candidate_count then
      raise exception 'AUTHOR_COHORT_ASSESSMENT_INVALID';
    end if;
    select count(*) filter (where value ->> 'classification' = 'candidate'),
           count(*) filter (where value ->> 'classification' = 'hold'),
           count(*) filter (where value ->> 'classification' = 'excluded')
      into actual_candidates, actual_holds, actual_excluded
      from jsonb_array_elements(item -> 'works');
    if actual_candidates <> coalesce((item -> 'counts' ->> 'candidate')::integer, -1) or
       actual_holds <> coalesce((item -> 'counts' ->> 'hold')::integer, -1) or
       actual_excluded <> coalesce((item -> 'counts' ->> 'excluded')::integer, -1) then
      raise exception 'AUTHOR_COHORT_ASSESSMENT_COUNTS_MISMATCH';
    end if;

    insert into public.amuhon_aozora_author_cohorts (
      person_id, official_name, search_aliases, readings, review_status, publication_status,
      policy_id, policy_version, policy_sha256, criteria_version, criteria_sha256, criteria_definition,
      automatic_new_works_approved, created_by
    ) values (
      item ->> 'personId', item ->> 'officialName', item -> 'aliases', item -> 'readings', 'candidate', 'unpublished',
      item -> 'policy' ->> 'policyId', item -> 'policy' ->> 'policyVersion', item -> 'policy' ->> 'policySha256',
      item -> 'criteria' ->> 'version', item -> 'criteria' ->> 'sha256', item -> 'criteria' -> 'definition', false, p_actor_user_id
    ) returning cohort_id into cohort_id_value;

    insert into public.amuhon_aozora_author_cohort_assessment_runs (
      cohort_id, catalog_fetched_at, catalog_sha256, work_count, candidate_count, hold_count, excluded_count,
      work_assessment_sha256, source_criteria_sha256, classification_runtime, assessed_by
    ) values (
      cohort_id_value, (item -> 'catalog' ->> 'fetchedAt')::timestamptz, item -> 'catalog' ->> 'sha256',
      candidate_count, actual_candidates, actual_holds, actual_excluded, item ->> 'workAssessmentSha256',
      item -> 'criteria' ->> 'sha256', item -> 'classificationRuntime', p_actor_user_id
    ) returning assessment_id into assessment_id_value;

    for assessment_item in select value from jsonb_array_elements(item -> 'works') loop
      if coalesce(assessment_item ->> 'workId', '') !~ '^[0-9]{1,12}$' or
         coalesce(assessment_item ->> 'classification', '') not in ('candidate', 'hold', 'excluded') or
         jsonb_typeof(assessment_item -> 'reasonCodes') is distinct from 'array' or
         coalesce(assessment_item ->> 'factsSha256', '') !~ '^[a-f0-9]{64}$' then
        raise exception 'AUTHOR_COHORT_WORK_ASSESSMENT_INVALID';
      end if;
      insert into public.amuhon_aozora_author_cohort_work_assessments (
        assessment_id, work_id, disposition, reason_codes, facts_sha256
      ) values (
        assessment_id_value, assessment_item ->> 'workId', assessment_item ->> 'classification',
        assessment_item -> 'reasonCodes', assessment_item ->> 'factsSha256'
      );
    end loop;

    update public.amuhon_aozora_author_cohorts
      set latest_assessment_id = assessment_id_value, updated_at = clock_timestamp()
      where cohort_id = cohort_id_value;
    insert into public.amuhon_aozora_author_cohort_events(cohort_id, event_type, actor_user_id, event_data)
      values (cohort_id_value, 'candidate_registered', p_actor_user_id, jsonb_build_object(
        'assessmentId', assessment_id_value, 'catalogSha256', item -> 'catalog' ->> 'sha256',
        'workAssessmentSha256', item ->> 'workAssessmentSha256', 'counts', item -> 'counts'
      ));
    inserted_ids := inserted_ids || jsonb_build_array(jsonb_build_object(
      'personId', item ->> 'personId', 'cohortId', cohort_id_value, 'assessmentId', assessment_id_value,
      'reviewStatus', 'candidate', 'publicationStatus', 'unpublished', 'counts', item -> 'counts'
    ));
  end loop;

  select count(*) into actual_work_count
    from jsonb_array_elements(p_candidates) as input(value);
  if actual_work_count <> jsonb_array_length(inserted_ids) then raise exception 'AUTHOR_COHORT_BATCH_INCOMPLETE'; end if;
  return jsonb_build_object('registered', inserted_ids);
exception when unique_violation then
  raise exception using errcode = '23505', message = 'AUTHOR_COHORT_ALREADY_EXISTS';
end;
$$;
revoke all on function public.register_amuhon_aozora_author_cohort_candidates_v1(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.register_amuhon_aozora_author_cohort_candidates_v1(uuid, jsonb) to service_role;

create or replace function public.get_amuhon_admin_aozora_author_cohorts_v1()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('cohorts', coalesce(jsonb_agg(row_value order by created_at desc), '[]'::jsonb))
  from (
    select cohort.cohort_id, cohort.person_id, cohort.official_name, cohort.search_aliases, cohort.readings,
      cohort.review_status, cohort.publication_status, cohort.policy_id, cohort.policy_version, cohort.policy_sha256,
      cohort.criteria_version, cohort.criteria_sha256, cohort.automatic_new_works_approved,
      cohort.created_at,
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
          'assessedAt', run.assessed_at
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

create or replace function public.get_amuhon_admin_aozora_author_cohort_assessments_v1(
  p_person_id text,
  p_disposition text default null,
  p_offset integer default 0,
  p_limit integer default 100
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  selected_assessment_id uuid;
  selected_work_count integer;
  selected_classification_runtime jsonb;
  result jsonb;
begin
  if coalesce(p_person_id, '') !~ '^[0-9]{1,12}$' or
     (p_disposition is not null and p_disposition not in ('candidate', 'hold', 'excluded')) or
     p_offset is null or p_offset < 0 or p_offset > 100000 or
     p_limit is null or p_limit < 1 or p_limit > 100 then
    return jsonb_build_object('ready', false, 'works', '[]'::jsonb);
  end if;

  select cohort.latest_assessment_id into selected_assessment_id
    from public.amuhon_aozora_author_cohorts as cohort where cohort.person_id = p_person_id;
  if not found or selected_assessment_id is null then
    return jsonb_build_object('ready', false, 'works', '[]'::jsonb);
  end if;
  select run.work_count, run.classification_runtime into selected_work_count, selected_classification_runtime
    from public.amuhon_aozora_author_cohort_assessment_runs as run where run.assessment_id = selected_assessment_id;

  select jsonb_build_object(
    'ready', true,
    'total', (select count(*) from public.amuhon_aozora_author_cohort_work_assessments as counted
      where counted.assessment_id = selected_assessment_id and (p_disposition is null or counted.disposition = p_disposition)),
    'catalogWorkCount', selected_work_count,
    'classificationRuntime', selected_classification_runtime,
    'works', coalesce(jsonb_agg(jsonb_build_object(
      'workId', page.work_id, 'disposition', page.disposition,
      'reasonCodes', page.reason_codes, 'factsSha256', page.facts_sha256
    ) order by length(page.work_id), page.work_id), '[]'::jsonb)
  ) into result
  from (
    select work_id, disposition, reason_codes, facts_sha256
    from public.amuhon_aozora_author_cohort_work_assessments
    where assessment_id = selected_assessment_id and (p_disposition is null or disposition = p_disposition)
    order by length(work_id), work_id
    offset p_offset limit p_limit
  ) as page;
  return result;
exception when others then
  return jsonb_build_object('ready', false, 'works', '[]'::jsonb);
end;
$$;
revoke all on function public.get_amuhon_admin_aozora_author_cohort_assessments_v1(text, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_admin_aozora_author_cohort_assessments_v1(text, text, integer, integer) to service_role;

comment on table public.amuhon_aozora_author_cohorts is
  'Author-ID-keyed review cohorts. Candidate registration is not approval or publication; saleability still uses the existing explicit approved scope.';
comment on table public.amuhon_aozora_author_cohort_assessment_runs is
  'Append-only catalog assessment runs with catalog, criteria, classifier, URL-validator versions and a per-work digest. Version mismatch requires re-evaluation.';
comment on table public.amuhon_aozora_author_cohort_work_assessments is
  'Per-work machine classification and official work-facts digest; candidate/hold/excluded are not legal approval.';
comment on table public.amuhon_aozora_author_cohort_exceptions is
  'Per-work hold, exclusion, or stop records for future cohort review workflows.';
comment on table public.amuhon_aozora_author_cohort_events is
  'Append-only audit history. No approval or publication RPC is included in this migration.';

notify pgrst, 'reload schema';
commit;
