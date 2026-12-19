begin;

-- Expose only the current effective-A work IDs and their exact rights-fact
-- digests to the server-side owner-only staging path. This is a read-only
-- candidate lookup and never creates commercial approval/publication events.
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
      select work.*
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
      where work.effective_class = 'A'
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

-- Worker-side final gate. Paid owner-only test orders are rendered only while
-- every snapshot work remains an exact current-A, non-stopped candidate.
create or replace function public._amuhon_private_staging_worker_scope_blocked_v1(p_book_snapshot jsonb)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  snapshot_count integer;
  snapshot_ids text[];
  candidate_pairs jsonb;
begin
  if jsonb_typeof(p_book_snapshot) is distinct from 'object' or
     jsonb_typeof(p_book_snapshot -> 'works') is distinct from 'array' then
    return true;
  end if;

  select count(*)::integer,
    array_agg(work.value ->> 'id' order by work.ordinality)
  into snapshot_count, snapshot_ids
  from jsonb_array_elements(p_book_snapshot -> 'works') with ordinality as work(value, ordinality);

  if snapshot_count not between 1 and 10 or
     exists (
       select 1
       from jsonb_array_elements(p_book_snapshot -> 'works') as work(value)
       where coalesce(work.value ->> 'id', '') !~ '^[0-9]{1,12}$' or
         coalesce(work.value -> 'catalogRights' ->> 'workFactsSha256', '') !~ '^[a-f0-9]{64}$'
     ) or cardinality(snapshot_ids) <> (select count(distinct snapshot_id.work_id) from unnest(snapshot_ids) as snapshot_id(work_id)) then
    return true;
  end if;

  candidate_pairs := public.get_amuhon_private_staging_a_rights_candidates_v1(snapshot_ids);
  if jsonb_array_length(candidate_pairs) <> snapshot_count or exists (
    select 1
    from jsonb_array_elements(p_book_snapshot -> 'works') as snapshot(value)
    where not exists (
      select 1 from jsonb_array_elements(candidate_pairs) as candidate(value)
      where candidate.value ->> 0 = snapshot.value ->> 'id'
        and candidate.value ->> 1 = snapshot.value -> 'catalogRights' ->> 'workFactsSha256'
    )
  ) then
    return true;
  end if;

  return exists (
    select 1
    from public.get_private_demo_scope_current_decisions() as decision
    cross join lateral jsonb_array_elements(p_book_snapshot -> 'works') as work(value)
    where decision.decision = 'ng' and (
      (decision.scope_type = 'work' and decision.subject_id = (work.value ->> 'id')) or
      (decision.scope_type = 'author' and exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(work.value -> 'catalogRights' -> 'contributors') = 'array'
            then work.value -> 'catalogRights' -> 'contributors' else '[]'::jsonb end
        ) as contributor(value)
        cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(contributor.value -> 'personIds') = 'array'
            then contributor.value -> 'personIds' else '[]'::jsonb end
        ) as person(id)
        where contributor.value ->> 'role' in ('著者', '作者', '原著者') and person.id = decision.subject_id
      ))
    )
  );
end;
$$;
alter function public._amuhon_private_staging_worker_scope_blocked_v1(jsonb) owner to postgres;
revoke all on function public._amuhon_private_staging_worker_scope_blocked_v1(jsonb) from public, anon, authenticated, service_role;

commit;
