-- Keep formal approvals and legal review history independent of availability.
-- A current manual classification supersedes the automatic one. Explicit stops win.
create or replace function public._amuhon_scope_ng_v1(p_work_id text, p_authors text[])
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.get_private_demo_scope_current_decisions() d
    where d.decision = 'ng' and (
      (d.scope_type = 'work' and d.subject_id = p_work_id) or
      (d.scope_type = 'author' and d.subject_id = any(p_authors))
    )
  );
$$;
revoke all on function public._amuhon_scope_ng_v1(text,text[]) from public, anon, authenticated, service_role;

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
    'canUse', effective_class = 'A' and not approval_held and publication_status <> '停止中'
      and not public._amuhon_scope_ng_v1(target.work_id, target.author_person_ids)
  );
end;
$$;
revoke all on function public._amuhon_aozora_rights_state_v1(text) from public, anon, authenticated, service_role;

-- Use the existing set-based effective-A query for the whole shelf.
-- Avoid thousands of single-work policy and history lookups per search.
create or replace function public.get_amuhon_public_aozora_rights_work_ids_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('workId', w.work_id, 'factsSha256', w.rights_facts_sha256)
    order by w.work_id), '[]'::jsonb)
  from jsonb_array_elements(public.get_amuhon_private_staging_a_rights_candidates_v1(null)) as c(pair)
  join public.amuhon_aozora_rights_catalog_works w
    on w.work_id = c.pair ->> 0 and w.rights_facts_sha256 = c.pair ->> 1
  join public.amuhon_aozora_rights_catalog_imports i on i.import_id = w.import_id and i.state = 'current'
  where not public._amuhon_scope_ng_v1(w.work_id, w.author_person_ids);
$$;
revoke all on function public.get_amuhon_public_aozora_rights_work_ids_v1() from public, anon, authenticated;
grant execute on function public.get_amuhon_public_aozora_rights_work_ids_v1() to service_role;

-- An edition may be bound at order time. Keep checking any pre-verified digest.
create or replace function public._amuhon_book_works_rights_approved_v1(p_works jsonb, p_require_notice boolean default false)
returns boolean language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare target_work jsonb; state jsonb; target public.amuhon_aozora_rights_catalog_works%rowtype; count_works integer := 0;
begin
  if jsonb_typeof(p_works) is distinct from 'array' or jsonb_array_length(p_works) not between 1 and 100 then return false; end if;
  for target_work in select item.value from jsonb_array_elements(p_works) item(value) loop
    count_works := count_works + 1;
    if jsonb_typeof(target_work) is distinct from 'object' or coalesce(target_work ->> 'id','') !~ '^[0-9]{1,12}$' then return false; end if;
    state := public._amuhon_aozora_rights_state_v1(target_work ->> 'id');
    if coalesce((state ->> 'canUse')::boolean,false) is not true or
       coalesce(target_work ->> 'sourceSha256','') !~ '^[a-f0-9]{64}$' or
       (state ->> 'verifiedEditionSha256' is not null and
        target_work ->> 'sourceSha256' is distinct from state ->> 'verifiedEditionSha256') then return false; end if;
    select work.* into target from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=target_work ->> 'id' and imp.state='current';
    if not found or target.title is distinct from target_work ->> 'title' or target.author is distinct from target_work ->> 'author' or
       target.card_url is distinct from target_work ->> 'cardUrl' or target.text_url is distinct from target_work ->> 'textUrl' or
       target.xhtml_url is distinct from target_work ->> 'xhtmlUrl' or target.contributors is distinct from target_work -> 'contributors' or
       target_work -> 'sourceMetadata' is distinct from target.source_metadata then return false; end if;
    if (target_work #>> '{catalogRights,classification}') is distinct from target.automatic_classification or
       (target_work #>> '{catalogRights,workFactsSha256}') is distinct from target.rights_facts_sha256 then return false; end if;
  end loop;
  return count_works = jsonb_array_length(p_works);
exception when others then return false;
end;
$$;
revoke all on function public._amuhon_book_works_rights_approved_v1(jsonb, boolean) from public, anon, authenticated, service_role;
