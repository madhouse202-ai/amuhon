begin;

-- One global policy version is activated only from a code-reviewed current
-- definition that already contains real operator/legal evidence. Work-level
-- approvals remain a separate state and A candidates can be auto-approved by
-- that policy after activation; no per-work lawyer approval is introduced.
create table if not exists public.amuhon_aozora_rights_policy_events (
  event_id bigint generated always as identity primary key,
  policy_id text not null,
  policy_version text not null,
  action text not null check (action in ('activated')),
  previous_definition_sha256 text check (previous_definition_sha256 is null or previous_definition_sha256 ~ '^[a-f0-9]{64}$'),
  definition_sha256 text not null check (definition_sha256 ~ '^[a-f0-9]{64}$'),
  actor text not null check (actor ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  legal_reviewed_by text not null check (length(btrim(legal_reviewed_by)) between 1 and 200),
  legal_review_evidence text not null check (length(btrim(legal_review_evidence)) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (policy_id, policy_version)
    references public.amuhon_aozora_rights_policy_registry(policy_id, policy_version) on delete restrict
);
create index if not exists amuhon_aozora_rights_policy_events_version_idx
  on public.amuhon_aozora_rights_policy_events(policy_id, policy_version, event_id desc);
alter table public.amuhon_aozora_rights_policy_events enable row level security;
revoke all on public.amuhon_aozora_rights_policy_events from public, anon, authenticated, service_role;
revoke all on sequence public.amuhon_aozora_rights_policy_events_event_id_seq from public, anon, authenticated, service_role;
drop trigger if exists amuhon_aozora_rights_policy_events_append_only on public.amuhon_aozora_rights_policy_events;
create trigger amuhon_aozora_rights_policy_events_append_only
  before update or delete on public.amuhon_aozora_rights_policy_events
  for each row execute function public._amuhon_aozora_rights_append_only_v1();

create or replace function public.activate_amuhon_aozora_rights_policy_v1(
  p_policy_version text, p_definition_sha256 text, p_policy_definition jsonb, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  existing public.amuhon_aozora_rights_policy_registry%rowtype;
  latest_version integer[];
  candidate_version integer[];
  prior_sha text;
  changed boolean := false;
begin
  if coalesce(p_policy_version, '') !~ '^\d+\.\d+\.\d+$' or
     coalesce(p_definition_sha256, '') !~ '^[a-f0-9]{64}$' or
     coalesce(p_actor, '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' or
     jsonb_typeof(p_policy_definition) is distinct from 'object' or
     p_policy_definition ->> 'policyId' is distinct from 'AMUHON-AOZORA-COMMERCIAL-USE' or
     p_policy_definition ->> 'version' is distinct from p_policy_version or
     p_policy_definition ->> 'status' is distinct from 'active' or
     p_policy_definition ->> 'legalReviewStatus' is distinct from 'confirmed' or
     length(btrim(coalesce(p_policy_definition ->> 'approvedBy', ''))) not between 1 and 200 or
     p_policy_definition ->> 'approvedBy' is distinct from p_actor or
     coalesce(p_policy_definition ->> 'approvedAt', '') = '' or
     length(btrim(coalesce(p_policy_definition ->> 'legalReviewedBy', ''))) not between 1 and 200 or
     coalesce(p_policy_definition ->> 'legalReviewedAt', '') = '' or
     length(btrim(coalesce(p_policy_definition ->> 'legalReviewEvidence', ''))) not between 1 and 1000 or
     jsonb_typeof(p_policy_definition -> 'eligibilityCriteria') is distinct from 'array' or
     jsonb_typeof(p_policy_definition -> 'references') is distinct from 'array' or
     jsonb_typeof(p_policy_definition -> 'scope') is distinct from 'array' or
     jsonb_typeof(p_policy_definition -> 'individualReviewConditions') is distinct from 'array' or
     jsonb_typeof(p_policy_definition -> 'exclusionConditions') is distinct from 'array' or
     jsonb_typeof(p_policy_definition -> 'humanReviewRequirements') is distinct from 'array' then
    raise exception 'RIGHTS_POLICY_ACTIVATION_INPUT_INVALID';
  end if;
  if jsonb_array_length(p_policy_definition -> 'eligibilityCriteria') < 1 or
     jsonb_array_length(p_policy_definition -> 'references') < 1 or
     jsonb_array_length(p_policy_definition -> 'scope') < 1 or
     jsonb_array_length(p_policy_definition -> 'individualReviewConditions') < 1 or
     jsonb_array_length(p_policy_definition -> 'exclusionConditions') < 1 or
     jsonb_array_length(p_policy_definition -> 'humanReviewRequirements') < 1 then
    raise exception 'RIGHTS_POLICY_ACTIVATION_INPUT_INVALID';
  end if;
  perform (p_policy_definition ->> 'approvedAt')::timestamptz;
  perform (p_policy_definition ->> 'legalReviewedAt')::timestamptz;
  if (p_policy_definition ->> 'approvedAt')::timestamptz > clock_timestamp() or
     (p_policy_definition ->> 'legalReviewedAt')::timestamptz > clock_timestamp() or
     (p_policy_definition ->> 'legalReviewedAt')::timestamptz > (p_policy_definition ->> 'approvedAt')::timestamptz then
    raise exception 'RIGHTS_POLICY_ACTIVATION_TIMESTAMP_INVALID';
  end if;
  candidate_version := string_to_array(p_policy_version, '.')::integer[];
  perform pg_advisory_xact_lock(hashtext('amuhon_aozora_rights_policy_activation'), hashtext(p_policy_version));

  select * into existing from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version
   for update;
  if found then
    if existing.policy_status = 'active' and existing.legal_review_status = 'confirmed' and
       existing.definition_sha256 = p_definition_sha256 then
      return jsonb_build_object('activated', true, 'alreadyActive', true, 'policyVersion', p_policy_version);
    end if;
    if existing.policy_status <> 'draft' or existing.legal_review_status <> 'unconfirmed' then
      raise exception 'RIGHTS_POLICY_VERSION_STATE_INVALID';
    end if;
    if (existing.policy_definition - array['status','legalReviewStatus','approvedBy','approvedAt','legalReviewedBy','legalReviewedAt','legalReviewEvidence']) is distinct from
       (p_policy_definition - array['status','legalReviewStatus','approvedBy','approvedAt','legalReviewedBy','legalReviewedAt','legalReviewEvidence']) then
      raise exception 'RIGHTS_POLICY_VERSION_BUMP_REQUIRED';
    end if;
    prior_sha := existing.definition_sha256;
    update public.amuhon_aozora_rights_policy_registry
       set definition_sha256 = p_definition_sha256, policy_status = 'active', legal_review_status = 'confirmed',
           policy_definition = p_policy_definition,
           approved_by = p_policy_definition ->> 'approvedBy', approved_at = (p_policy_definition ->> 'approvedAt')::timestamptz,
           legal_reviewed_by = p_policy_definition ->> 'legalReviewedBy', legal_reviewed_at = (p_policy_definition ->> 'legalReviewedAt')::timestamptz,
           legal_review_evidence = p_policy_definition ->> 'legalReviewEvidence', updated_at = clock_timestamp()
     where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version;
    changed := true;
  else
    select string_to_array(policy_version, '.')::integer[] into latest_version
      from public.amuhon_aozora_rights_policy_registry
     where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
     order by string_to_array(policy_version, '.')::integer[] desc limit 1;
    if latest_version is not null and candidate_version <= latest_version then
      raise exception 'RIGHTS_POLICY_VERSION_MUST_INCREASE';
    end if;
    insert into public.amuhon_aozora_rights_policy_registry(
      policy_id, policy_version, definition_sha256, policy_status, legal_review_status, policy_definition,
      approved_by, approved_at, legal_reviewed_by, legal_reviewed_at, legal_review_evidence
    ) values (
      'AMUHON-AOZORA-COMMERCIAL-USE', p_policy_version, p_definition_sha256, 'active', 'confirmed', p_policy_definition,
      p_policy_definition ->> 'approvedBy', (p_policy_definition ->> 'approvedAt')::timestamptz,
      p_policy_definition ->> 'legalReviewedBy', (p_policy_definition ->> 'legalReviewedAt')::timestamptz,
      p_policy_definition ->> 'legalReviewEvidence'
    );
  end if;

  insert into public.amuhon_aozora_rights_policy_events(
    policy_id, policy_version, action, previous_definition_sha256, definition_sha256,
    actor, legal_reviewed_by, legal_review_evidence
  ) values (
    'AMUHON-AOZORA-COMMERCIAL-USE', p_policy_version, 'activated', prior_sha, p_definition_sha256,
    p_actor, p_policy_definition ->> 'legalReviewedBy', p_policy_definition ->> 'legalReviewEvidence'
  );
  return jsonb_build_object('activated', true, 'alreadyActive', false, 'updatedDraft', changed, 'policyVersion', p_policy_version);
end;
$$;
revoke all on function public.activate_amuhon_aozora_rights_policy_v1(text, text, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.activate_amuhon_aozora_rights_policy_v1(text, text, jsonb, text) to service_role;

create or replace function public._amuhon_aozora_rights_state_v1(p_work_id text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  target public.amuhon_aozora_rights_catalog_works%rowtype;
  active_policy boolean := false;
  active_policy_version text;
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
  has_permission boolean := false;
begin
  select work.* into target from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id = work.import_id
   where work.work_id = p_work_id and imp.state = 'current';
  if not found then return jsonb_build_object('found', false, 'canUse', false); end if;
  select policy_version into active_policy_version from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_status = 'active' and legal_review_status = 'confirmed'
   order by created_at desc, policy_version desc limit 1;
  active_policy := found;
  select * into manual_event from public.amuhon_aozora_rights_manual_decision_events
   where work_id = target.work_id order by event_id desc limit 1;
  if found and manual_event.import_id = target.import_id and manual_event.rights_facts_sha256 = target.rights_facts_sha256 then
    effective_class := manual_event.decision;
    has_permission := nullif(btrim(manual_event.license_reference), '') is not null;
  else effective_class := target.automatic_classification; end if;
  select * into approval_event from public.amuhon_aozora_rights_approval_events
   where work_id = target.work_id order by event_id desc limit 1;
  if active_policy and effective_class = 'A' and not (found and
       approval_event.import_id = target.import_id and approval_event.rights_facts_sha256 = target.rights_facts_sha256 and
       approval_event.action in ('suspend', 'revoke')) and
       (not ('あり' = any(target.work_copyright_flags) or 'あり' = any(target.person_copyright_flags)) or has_permission) then
    approval_status := '承認済み';
  elsif found and approval_event.import_id = target.import_id and approval_event.rights_facts_sha256 = target.rights_facts_sha256 and
        approval_event.action in ('suspend','revoke') then approval_status := '承認停止'; end if;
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
    'verifiedEditionSha256', effective_edition_sha,
    'canUse', active_policy and approval_status = '承認済み' and publication_status = '公開中' and not stopped
      and effective_technical = '製本可能' and effective_edition_sha is not null
  );
end;
$$;
revoke all on function public._amuhon_aozora_rights_state_v1(text) from public, anon, authenticated, service_role;

create or replace function public.record_amuhon_aozora_rights_approval_v1(
  p_work_id text, p_action text, p_reason text, p_evidence_reference text,
  p_license_reference text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; current_policy record; state jsonb; inserted_event_id bigint;
begin
  if p_action not in ('approve','suspend','revoke') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or
     length(btrim(coalesce(p_evidence_reference,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' then
    raise exception 'RIGHTS_APPROVAL_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id
   where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  select policy_id, policy_version into current_policy from public.amuhon_aozora_rights_policy_registry
   where policy_id='AMUHON-AOZORA-COMMERCIAL-USE' and policy_status='active' and legal_review_status='confirmed'
   order by created_at desc, policy_version desc limit 1;
  if p_action='approve' and not found then raise exception 'RIGHTS_COMMON_POLICY_NOT_ACTIVE'; end if;
  state := public._amuhon_aozora_rights_state_v1(p_work_id);
  if p_action='approve' and state ->> 'effectiveClass' <> 'A' then raise exception 'RIGHTS_WORK_NOT_CLASS_A'; end if;
  if p_action='approve' and ('あり'=any(target.work_copyright_flags) or 'あり'=any(target.person_copyright_flags)) and
     nullif(btrim(p_license_reference),'') is null then raise exception 'RIGHTS_APPROVAL_REQUIRES_LICENSE'; end if;
  insert into public.amuhon_aozora_rights_approval_events(work_id,import_id,rights_facts_sha256,action,reason,evidence_reference,
    license_reference,policy_id,policy_version,actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_action,btrim(p_reason),btrim(p_evidence_reference),
    nullif(btrim(p_license_reference),''),'AMUHON-AOZORA-COMMERCIAL-USE',
    coalesce(current_policy.policy_version,'2.0.0'),p_actor) returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) to service_role;

create or replace function public.get_admin_amuhon_aozora_rights_policy_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'policyId', registry.policy_id,
    'policyVersion', registry.policy_version,
    'status', registry.policy_status,
    'legalReviewStatus', registry.legal_review_status,
    'approvedBy', registry.approved_by,
    'approvedAt', registry.approved_at,
    'legalReviewedBy', registry.legal_reviewed_by,
    'legalReviewedAt', registry.legal_reviewed_at,
    'legalReviewEvidence', registry.legal_review_evidence,
    'activationEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'action', event.action,
        'policyVersion', event.policy_version,
        'actor', event.actor,
        'legalReviewedBy', event.legal_reviewed_by,
        'legalReviewEvidence', event.legal_review_evidence,
        'createdAt', event.created_at
      ) order by event.event_id desc)
      from public.amuhon_aozora_rights_policy_events event
      where event.policy_id = registry.policy_id
        and event.policy_version = registry.policy_version
    ), '[]'::jsonb)
  )
  from public.amuhon_aozora_rights_policy_registry registry
  where registry.policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
  order by string_to_array(registry.policy_version, '.')::integer[] desc, registry.created_at desc
  limit 1;
$$;
revoke all on function public.get_admin_amuhon_aozora_rights_policy_v1() from public, anon, authenticated, service_role;
grant execute on function public.get_admin_amuhon_aozora_rights_policy_v1() to service_role;

notify pgrst, 'reload schema';
commit;
