begin;

create index amuhon_rights_history_by_work_idx
  on public.amuhon_aozora_rights_catalog_works(work_id, import_id);

-- Negative actions follow work ID. A new batch never constitutes a release.
create view public._amuhon_catalog_controls_v1 with (security_invoker=true) as
select w.work_id, w as catalog_record, review.needs_review,
  case when m.decision in ('B','C') then m.decision
       when review.needs_review and w.automatic_classification='A' then 'B'
       else w.automatic_classification end as effective_class,
  -- Existing explicit denials remain vetoes. No positive cohort approval is required.
  (coalesce(a.action in ('suspend','revoke'),false)
    or exists (select from public.amuhon_aozora_author_cohorts c
      where c.person_id=any(w.author_person_ids)
        and (c.review_status in ('rejected','suspended') or c.publication_status='suspended'))
    or exists (select from public.amuhon_aozora_author_cohort_exceptions x
      where x.work_id=w.work_id and x.active)) as approval_held,
  coalesce(p.action in ('suspend','unpublish'),false) as publication_blocked,
  coalesce(p.action='publish' and p.import_id=w.import_id
    and p.rights_facts_sha256=w.rights_facts_sha256,false) as published,
  public._amuhon_work_rights_manual_stop_active_v1(w.work_id) as manual_stopped
from public.amuhon_aozora_rights_catalog_works w
join public.amuhon_aozora_rights_catalog_imports i on i.import_id=w.import_id and i.state='current'
left join lateral (
  select e.* from public.amuhon_aozora_rights_manual_decision_events e
  where e.work_id=w.work_id order by e.event_id desc limit 1
) m on true
left join public.amuhon_aozora_rights_catalog_imports reviewed on reviewed.import_id=m.import_id
left join lateral (
  select action from public.amuhon_aozora_rights_approval_events e
  where e.work_id=w.work_id order by e.event_id desc limit 1
) a on true
left join lateral (
  select action,import_id,rights_facts_sha256 from public.amuhon_aozora_rights_publication_events e
  where e.work_id=w.work_id order by e.event_id desc limit 1
) p on true
-- A change followed by a reversal still needs explicit review. Ignore loading imports.
cross join lateral (
  select exists (
    select from public.amuhon_aozora_rights_catalog_works prev
    join public.amuhon_aozora_rights_catalog_imports h on h.import_id=prev.import_id
    where prev.work_id=w.work_id and h.state='superseded'
      and (prev.rights_facts_sha256,prev.official_classification,prev.automatic_classification)
        is distinct from (w.rights_facts_sha256,w.official_classification,w.automatic_classification)
      and not coalesce(m.decision='A' and m.rights_facts_sha256=w.rights_facts_sha256
        and (m.import_id=w.import_id or h.activated_at < reviewed.activated_at),false)
  ) as needs_review
) review;
revoke all on public._amuhon_catalog_controls_v1 from public, anon, authenticated, service_role;

create or replace function public._amuhon_aozora_rights_state_v1(p_work_id text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  target public.amuhon_aozora_rights_catalog_works%rowtype;
  active_policy boolean := false;
  active_policy_version text;
  latest_policy_action text;
  decision record;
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
  select * into strict decision from public._amuhon_catalog_controls_v1 where work_id=p_work_id;
  effective_class := decision.effective_class;
  approval_held := decision.approval_held;
  auto_approval_eligible := effective_class = 'A' and not approval_held and
    public._amuhon_official_rights_clear_v1(target);
  if active_policy and auto_approval_eligible then approval_status := '承認済み';
  elsif approval_held then approval_status := '承認停止'; end if;
  stopped := decision.manual_stopped;
  if decision.published then publication_status := '公開中'; end if;
  if decision.publication_blocked or stopped then publication_status := '停止中'; end if;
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
    'activePolicyVersion', active_policy_version, 'factsCurrent', not decision.needs_review,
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
    select coalesce(jsonb_agg(jsonb_build_array(work_id, (catalog_record).rights_facts_sha256)
      order by work_id), '[]'::jsonb)
    from public._amuhon_catalog_controls_v1
    where (p_work_ids is null or work_id=any(p_work_ids))
      and effective_class='A' and not approval_held and not publication_blocked and not manual_stopped
      and public._amuhon_official_rights_clear_v1(catalog_record)
      and not public._amuhon_scope_ng_v1(work_id,(catalog_record).author_person_ids)
  );
end;
$$;
alter function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) owner to postgres;
revoke all on function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) from public, anon, authenticated, service_role;
grant execute on function public.get_amuhon_private_staging_a_rights_candidates_v1(text[]) to service_role;

create or replace function public.get_admin_amuhon_aozora_rights_summary_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with classified as (
    select work_id,(catalog_record).title,(catalog_record).author,
      (catalog_record).automatic_classification,effective_class,approval_held,
      effective_class='A' and not approval_held and
        public._amuhon_official_rights_clear_v1(catalog_record) as auto_approval_eligible
    from public._amuhon_catalog_controls_v1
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

commit;
