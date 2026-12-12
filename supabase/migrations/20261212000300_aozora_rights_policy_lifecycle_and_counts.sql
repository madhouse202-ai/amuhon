begin;

alter table public.amuhon_aozora_rights_policy_events
  add column if not exists reason text,
  add column if not exists affected_work_count integer check (affected_work_count is null or affected_work_count >= 0);
alter table public.amuhon_aozora_rights_policy_events
  drop constraint if exists amuhon_aozora_rights_policy_events_action_check;
alter table public.amuhon_aozora_rights_policy_events
  add constraint amuhon_aozora_rights_policy_events_action_check
    check (action in ('activated', 'deactivated')),
  add constraint amuhon_aozora_rights_policy_events_reason_check
    check ((action = 'activated' and reason is null) or
           (action = 'deactivated' and length(btrim(coalesce(reason, ''))) between 1 and 2000));

create or replace function public.get_admin_amuhon_aozora_rights_summary_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with current_work as (
    select work.* from public.amuhon_aozora_rights_catalog_works work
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
      (manual.import_id = work.import_id and manual.rights_facts_sha256 = work.rights_facts_sha256 and
        nullif(btrim(manual.license_reference), '') is not null) as has_license,
      (approval.import_id = work.import_id and approval.rights_facts_sha256 = work.rights_facts_sha256 and
        approval.action in ('suspend', 'revoke')) as approval_held
    from current_work work
    left join latest_manual manual on manual.work_id = work.work_id
    left join latest_approval approval on approval.work_id = work.work_id
  ), classified as (
    select effective.*,
      (effective_class = 'A' and not coalesce(approval_held, false) and
        (not ('あり' = any(work_copyright_flags) or 'あり' = any(person_copyright_flags)) or coalesce(has_license, false)))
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

create or replace function public.get_admin_amuhon_aozora_rights_policy_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'policyId', registry.policy_id,
    'policyVersion', registry.policy_version,
    'status', case
      when registry.policy_status = 'active' and registry.legal_review_status = 'confirmed' and latest.action = 'activated' then 'active'
      when registry.policy_status = 'active' and registry.legal_review_status = 'confirmed' and latest.action = 'deactivated' then 'suspended'
      else registry.policy_status end,
    'legalReviewStatus', registry.legal_review_status,
    'approvedBy', registry.approved_by,
    'approvedAt', registry.approved_at,
    'legalReviewedBy', registry.legal_reviewed_by,
    'legalReviewedAt', registry.legal_reviewed_at,
    'legalReviewEvidence', registry.legal_review_evidence,
    'effectiveActive', coalesce(active_policy.policy_version is not null and active_policy.action = 'activated', false),
    'activePolicyVersion', active_policy.policy_version,
    'activationEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'action', event.action,
        'policyVersion', event.policy_version,
        'actor', event.actor,
        'legalReviewedBy', event.legal_reviewed_by,
        'legalReviewEvidence', event.legal_review_evidence,
        'reason', event.reason,
        'affectedWorkCount', event.affected_work_count,
        'createdAt', event.created_at
      ) order by event.event_id desc)
      from public.amuhon_aozora_rights_policy_events event
      where event.policy_id = registry.policy_id
    ), '[]'::jsonb),
    'policyVersions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'policyVersion', version.policy_version,
        'status', case
          when version.policy_status = 'active' and version.legal_review_status = 'confirmed' and version_event.action = 'deactivated' then 'suspended'
          when version.policy_status = 'active' and version.legal_review_status = 'confirmed' and version_event.action = 'activated' then 'active'
          else version.policy_status end,
        'legalReviewStatus', version.legal_review_status,
        'createdAt', version.created_at,
        'updatedAt', version.updated_at
      ) order by string_to_array(version.policy_version, '.')::integer[] desc)
      from public.amuhon_aozora_rights_policy_registry version
      left join lateral (
        select event.action from public.amuhon_aozora_rights_policy_events event
        where event.policy_id = version.policy_id and event.policy_version = version.policy_version
        order by event.event_id desc limit 1
      ) version_event on true
      where version.policy_id = registry.policy_id
    ), '[]'::jsonb)
  )
  from public.amuhon_aozora_rights_policy_registry registry
  left join lateral (
    select event.action from public.amuhon_aozora_rights_policy_events event
    where event.policy_id = registry.policy_id and event.policy_version = registry.policy_version
    order by event.event_id desc limit 1
  ) latest on true
  left join lateral (
    select active.policy_version, active_event.action
    from public.amuhon_aozora_rights_policy_registry active
    left join lateral (
      select event.action from public.amuhon_aozora_rights_policy_events event
      where event.policy_id = active.policy_id and event.policy_version = active.policy_version
      order by event.event_id desc limit 1
    ) active_event on true
    where active.policy_id = registry.policy_id and active.policy_status = 'active'
      and active.legal_review_status = 'confirmed'
    order by string_to_array(active.policy_version, '.')::integer[] desc, active.created_at desc
    limit 1
  ) active_policy on true
  where registry.policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
  order by string_to_array(registry.policy_version, '.')::integer[] desc, registry.created_at desc
  limit 1;
$$;
revoke all on function public.get_admin_amuhon_aozora_rights_policy_v1() from public, anon, authenticated, service_role;
grant execute on function public.get_admin_amuhon_aozora_rights_policy_v1() to service_role;

create or replace function public.deactivate_amuhon_aozora_rights_policy_v1(
  p_policy_version text, p_reason text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  current_policy public.amuhon_aozora_rights_policy_registry%rowtype;
  last_action text;
  affected_count integer;
  last_affected_count integer;
begin
  if coalesce(p_policy_version, '') !~ '^\d+\.\d+\.\d+$' or
     length(btrim(coalesce(p_reason, ''))) not between 1 and 2000 or
     coalesce(p_actor, '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'RIGHTS_POLICY_DEACTIVATION_INPUT_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtext('amuhon_aozora_rights_policy_activation'), hashtext(p_policy_version));
  select * into current_policy from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version
   for update;
  if not found or current_policy.legal_review_status <> 'confirmed' then
    raise exception 'RIGHTS_POLICY_NOT_EFFECTIVELY_ACTIVE';
  end if;
  select action into last_action from public.amuhon_aozora_rights_policy_events
   where policy_id = current_policy.policy_id and policy_version = current_policy.policy_version
   order by event_id desc limit 1;
  if current_policy.policy_status = 'suspended' and last_action = 'deactivated' then
    select affected_work_count into last_affected_count from public.amuhon_aozora_rights_policy_events
     where policy_id = current_policy.policy_id and policy_version = current_policy.policy_version
       and action = 'deactivated' order by event_id desc limit 1;
    return jsonb_build_object('deactivated', true, 'alreadyDeactivated', true,
      'policyVersion', p_policy_version, 'affectedWorkCount', last_affected_count);
  end if;
  if current_policy.policy_status <> 'active' or last_action is distinct from 'activated' then
    raise exception 'RIGHTS_POLICY_NOT_EFFECTIVELY_ACTIVE';
  end if;
  select coalesce((public.get_admin_amuhon_aozora_rights_summary_v1() -> 'formalApprovalCounts' ->> 'approved')::integer, 0)
    into affected_count;
  update public.amuhon_aozora_rights_policy_registry
     set policy_status = 'suspended',
         policy_definition = jsonb_set(policy_definition, '{status}', '"suspended"'::jsonb, false),
         updated_at = clock_timestamp()
   where policy_id = current_policy.policy_id and policy_version = current_policy.policy_version;
  insert into public.amuhon_aozora_rights_policy_events(
    policy_id, policy_version, action, previous_definition_sha256, definition_sha256,
    actor, legal_reviewed_by, legal_review_evidence, reason, affected_work_count
  ) values (
    current_policy.policy_id, current_policy.policy_version, 'deactivated', current_policy.definition_sha256,
    current_policy.definition_sha256, p_actor, current_policy.legal_reviewed_by,
    current_policy.legal_review_evidence, btrim(p_reason), affected_count
  );
  return jsonb_build_object('deactivated', true, 'alreadyDeactivated', false,
    'policyVersion', p_policy_version, 'affectedWorkCount', affected_count);
end;
$$;
revoke all on function public.deactivate_amuhon_aozora_rights_policy_v1(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.deactivate_amuhon_aozora_rights_policy_v1(text, text, text) to service_role;

create or replace function public.reactivate_amuhon_aozora_rights_policy_v1(
  p_policy_version text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  current_policy public.amuhon_aozora_rights_policy_registry%rowtype;
  last_action text;
  target_count integer;
begin
  if coalesce(p_policy_version, '') !~ '^\d+\.\d+\.\d+$' or
     coalesce(p_actor, '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'RIGHTS_POLICY_REACTIVATION_INPUT_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtext('amuhon_aozora_rights_policy_activation'), hashtext(p_policy_version));
  select * into current_policy from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version
   for update;
  if not found or current_policy.legal_review_status <> 'confirmed' then
    raise exception 'RIGHTS_POLICY_NOT_REACTIVATABLE';
  end if;
  select action into last_action from public.amuhon_aozora_rights_policy_events
   where policy_id = current_policy.policy_id and policy_version = current_policy.policy_version
   order by event_id desc limit 1;
  if current_policy.policy_status = 'active' and last_action = 'activated' then
    return jsonb_build_object('activated', true, 'alreadyActive', true, 'policyVersion', p_policy_version);
  end if;
  if current_policy.policy_status <> 'suspended' or last_action is distinct from 'deactivated' then
    raise exception 'RIGHTS_POLICY_NOT_REACTIVATABLE';
  end if;
  if exists (select 1 from public.amuhon_aozora_rights_policy_registry other_policy
    where other_policy.policy_id = current_policy.policy_id and other_policy.policy_status = 'active'
      and other_policy.policy_version <> current_policy.policy_version) then
    raise exception 'RIGHTS_POLICY_ANOTHER_VERSION_ACTIVE';
  end if;
  update public.amuhon_aozora_rights_policy_registry
     set policy_status = 'active',
         policy_definition = jsonb_set(policy_definition, '{status}', '"active"'::jsonb, false),
         updated_at = clock_timestamp()
   where policy_id = current_policy.policy_id and policy_version = current_policy.policy_version;
  select coalesce((public.get_admin_amuhon_aozora_rights_summary_v1() ->> 'aApprovalTargetCount')::integer, 0)
    into target_count;
  insert into public.amuhon_aozora_rights_policy_events(
    policy_id, policy_version, action, previous_definition_sha256, definition_sha256,
    actor, legal_reviewed_by, legal_review_evidence, affected_work_count
  ) values (
    current_policy.policy_id, current_policy.policy_version, 'activated', current_policy.definition_sha256,
    current_policy.definition_sha256, p_actor, current_policy.legal_reviewed_by,
    current_policy.legal_review_evidence, target_count
  );
  return jsonb_build_object('activated', true, 'alreadyActive', false,
    'policyVersion', p_policy_version, 'affectedWorkCount', target_count);
end;
$$;
revoke all on function public.reactivate_amuhon_aozora_rights_policy_v1(text, text) from public, anon, authenticated, service_role;
grant execute on function public.reactivate_amuhon_aozora_rights_policy_v1(text, text) to service_role;

create or replace function public._suspend_prior_amuhon_aozora_policy_v1(
  p_policy_id text, p_new_version text, p_actor text
) returns integer language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  prior public.amuhon_aozora_rights_policy_registry%rowtype;
  prior_action text;
  affected_count integer := 0;
begin
  for prior in
    select * from public.amuhon_aozora_rights_policy_registry
     where policy_id = p_policy_id and policy_status = 'active' and policy_version <> p_new_version
     order by string_to_array(policy_version, '.')::integer[] desc
     for update
  loop
    if prior.legal_review_status <> 'confirmed' then raise exception 'RIGHTS_POLICY_PRIOR_VERSION_NOT_CONFIRMED'; end if;
    select event.action into prior_action from public.amuhon_aozora_rights_policy_events event
     where event.policy_id = prior.policy_id and event.policy_version = prior.policy_version
     order by event.event_id desc limit 1;
    if prior_action is distinct from 'activated' then raise exception 'RIGHTS_POLICY_PRIOR_VERSION_STATE_INVALID'; end if;
    select coalesce((public.get_admin_amuhon_aozora_rights_summary_v1() -> 'formalApprovalCounts' ->> 'approved')::integer, 0)
      into affected_count;
    update public.amuhon_aozora_rights_policy_registry
       set policy_status = 'suspended',
           policy_definition = jsonb_set(policy_definition, '{status}', '"suspended"'::jsonb, false),
           updated_at = clock_timestamp()
     where policy_id = prior.policy_id and policy_version = prior.policy_version;
    insert into public.amuhon_aozora_rights_policy_events(
      policy_id, policy_version, action, previous_definition_sha256, definition_sha256,
      actor, legal_reviewed_by, legal_review_evidence, reason, affected_work_count
    ) values (
      prior.policy_id, prior.policy_version, 'deactivated', prior.definition_sha256,
      prior.definition_sha256, p_actor, prior.legal_reviewed_by, prior.legal_review_evidence,
      '新しい共通判定基準版の有効化に伴う切替', affected_count
    );
  end loop;
  return affected_count;
end;
$$;
revoke all on function public._suspend_prior_amuhon_aozora_policy_v1(text, text, text) from public, anon, authenticated, service_role;

drop function public.activate_amuhon_aozora_rights_policy_v1(text, text, jsonb, text);
create function public.activate_amuhon_aozora_rights_policy_v1(
  p_policy_version text, p_definition_sha256 text, p_policy_definition jsonb, p_actor text,
  p_expected_work_count integer
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  existing public.amuhon_aozora_rights_policy_registry%rowtype;
  latest_version integer[];
  candidate_version integer[];
  prior_sha text;
  changed boolean := false;
  last_action text;
  target_count integer;
begin
  if coalesce(p_policy_version, '') !~ '^\d+\.\d+\.\d+$' or
     coalesce(p_definition_sha256, '') !~ '^[a-f0-9]{64}$' or
     p_expected_work_count is null or p_expected_work_count < 0 or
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
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version for update;
  if found then
    if existing.policy_status = 'active' and existing.legal_review_status = 'confirmed' and existing.definition_sha256 = p_definition_sha256 then
      select action into last_action from public.amuhon_aozora_rights_policy_events
       where policy_id = existing.policy_id and policy_version = existing.policy_version order by event_id desc limit 1;
      if last_action = 'activated' then
        return jsonb_build_object('activated', true, 'alreadyActive', true, 'policyVersion', p_policy_version);
      end if;
      if last_action is distinct from 'deactivated' then raise exception 'RIGHTS_POLICY_VERSION_STATE_INVALID'; end if;
    elsif existing.policy_status <> 'draft' or existing.legal_review_status <> 'unconfirmed' then
      raise exception 'RIGHTS_POLICY_VERSION_STATE_INVALID';
    elsif (existing.policy_definition - array['status','legalReviewStatus','approvedBy','approvedAt','legalReviewedBy','legalReviewedAt','legalReviewEvidence']) is distinct from
       (p_policy_definition - array['status','legalReviewStatus','approvedBy','approvedAt','legalReviewedBy','legalReviewedAt','legalReviewEvidence']) then
      raise exception 'RIGHTS_POLICY_VERSION_BUMP_REQUIRED';
    else
      select coalesce((public.get_admin_amuhon_aozora_rights_summary_v1() ->> 'aApprovalTargetCount')::integer, 0)
        into target_count;
      if target_count <> p_expected_work_count then raise exception 'RIGHTS_POLICY_PREVIEW_COUNT_CHANGED'; end if;
      perform public._suspend_prior_amuhon_aozora_policy_v1(
        'AMUHON-AOZORA-COMMERCIAL-USE', p_policy_version, p_actor
      );
      prior_sha := existing.definition_sha256;
      update public.amuhon_aozora_rights_policy_registry
         set definition_sha256 = p_definition_sha256, policy_status = 'active', legal_review_status = 'confirmed',
             policy_definition = p_policy_definition, approved_by = p_policy_definition ->> 'approvedBy',
             approved_at = (p_policy_definition ->> 'approvedAt')::timestamptz,
             legal_reviewed_by = p_policy_definition ->> 'legalReviewedBy',
             legal_reviewed_at = (p_policy_definition ->> 'legalReviewedAt')::timestamptz,
             legal_review_evidence = p_policy_definition ->> 'legalReviewEvidence', updated_at = clock_timestamp()
       where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE' and policy_version = p_policy_version;
      changed := true;
    end if;
  else
    select string_to_array(policy_version, '.')::integer[] into latest_version
      from public.amuhon_aozora_rights_policy_registry
     where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
     order by string_to_array(policy_version, '.')::integer[] desc limit 1;
    if latest_version is not null and candidate_version <= latest_version then
      raise exception 'RIGHTS_POLICY_VERSION_MUST_INCREASE';
    end if;
    select coalesce((public.get_admin_amuhon_aozora_rights_summary_v1() ->> 'aApprovalTargetCount')::integer, 0)
      into target_count;
    if target_count <> p_expected_work_count then raise exception 'RIGHTS_POLICY_PREVIEW_COUNT_CHANGED'; end if;
    perform public._suspend_prior_amuhon_aozora_policy_v1(
      'AMUHON-AOZORA-COMMERCIAL-USE', p_policy_version, p_actor
    );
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
    actor, legal_reviewed_by, legal_review_evidence, affected_work_count
  ) values (
    'AMUHON-AOZORA-COMMERCIAL-USE', p_policy_version, 'activated', prior_sha, p_definition_sha256,
    p_actor, p_policy_definition ->> 'legalReviewedBy', p_policy_definition ->> 'legalReviewEvidence', target_count
  );
  return jsonb_build_object('activated', true, 'alreadyActive', false, 'updatedDraft', changed,
    'policyVersion', p_policy_version, 'affectedWorkCount', target_count);
end;
$$;
revoke all on function public.activate_amuhon_aozora_rights_policy_v1(text, text, jsonb, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.activate_amuhon_aozora_rights_policy_v1(text, text, jsonb, text, integer) to service_role;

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
  has_permission boolean := false;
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
    has_permission := nullif(btrim(manual_event.license_reference), '') is not null;
  else effective_class := target.automatic_classification; end if;
  select * into approval_event from public.amuhon_aozora_rights_approval_events
   where work_id = target.work_id order by event_id desc limit 1;
  approval_held := found and approval_event.import_id = target.import_id and
    approval_event.rights_facts_sha256 = target.rights_facts_sha256 and approval_event.action in ('suspend','revoke');
  auto_approval_eligible := effective_class = 'A' and not approval_held and
    (not ('あり' = any(target.work_copyright_flags) or 'あり' = any(target.person_copyright_flags)) or has_permission);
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
declare target public.amuhon_aozora_rights_catalog_works%rowtype; state jsonb; inserted_event_id bigint;
begin
  if p_action not in ('approve','suspend','revoke') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or
     length(btrim(coalesce(p_evidence_reference,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' then
    raise exception 'RIGHTS_APPROVAL_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id
   where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  state := public._amuhon_aozora_rights_state_v1(p_work_id);
  if p_action='approve' and coalesce((state ->> 'policyActive')::boolean, false) is not true then raise exception 'RIGHTS_COMMON_POLICY_NOT_ACTIVE'; end if;
  if p_action='approve' and state ->> 'effectiveClass' <> 'A' then raise exception 'RIGHTS_WORK_NOT_CLASS_A'; end if;
  if p_action='approve' and ('あり'=any(target.work_copyright_flags) or 'あり'=any(target.person_copyright_flags)) and
     nullif(btrim(p_license_reference),'') is null then raise exception 'RIGHTS_APPROVAL_REQUIRES_LICENSE'; end if;
  insert into public.amuhon_aozora_rights_approval_events(work_id,import_id,rights_facts_sha256,action,reason,evidence_reference,
    license_reference,policy_id,policy_version,actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_action,btrim(p_reason),btrim(p_evidence_reference),
    nullif(btrim(p_license_reference),''),'AMUHON-AOZORA-COMMERCIAL-USE',
    coalesce(state ->> 'activePolicyVersion','2.0.0'),p_actor) returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
