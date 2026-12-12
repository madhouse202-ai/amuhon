begin;

create or replace function public.record_amuhon_aozora_rights_manual_decision_v1(
  p_work_id text, p_decision text, p_reason text, p_evidence_reference text,
  p_license_reference text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; inserted_event_id bigint;
begin
  if coalesce(p_work_id,'') !~ '^[0-9]{1,12}$' or p_decision not in ('A','B','C') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or length(btrim(coalesce(p_evidence_reference,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' then raise exception 'RIGHTS_DECISION_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  if p_decision = 'A' and (('あり' = any(target.work_copyright_flags)) or ('あり' = any(target.person_copyright_flags)) or target.official_classification = '不明' or target.missing_work_flag_rows > 0 or target.missing_person_flag_rows > 0 or target.incomplete_contributor_rows > 0) and nullif(btrim(p_license_reference),'') is null then
    raise exception 'RIGHTS_A_REQUIRES_PERMISSION_EVIDENCE';
  end if;
  insert into public.amuhon_aozora_rights_manual_decision_events(work_id, import_id, rights_facts_sha256, decision, reason, evidence_reference, license_reference, actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_decision,btrim(p_reason),btrim(p_evidence_reference),nullif(btrim(p_license_reference),''),p_actor)
  returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_manual_decision_v1(text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_amuhon_aozora_rights_manual_decision_v1(text,text,text,text,text,text) to service_role;

create or replace function public.record_amuhon_aozora_rights_publication_v1(
  p_work_id text, p_action text, p_reason text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; state jsonb; inserted_event_id bigint;
begin
  if p_action not in ('publish','unpublish','suspend') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' then raise exception 'RIGHTS_PUBLICATION_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  state := public._amuhon_aozora_rights_state_v1(p_work_id);
  if p_action='publish' and (state ->> 'formalApprovalStatus' <> '承認済み' or state ->> 'technicalStatus' <> '製本可能' or state ->> 'manualStop' = 'true') then raise exception 'RIGHTS_PUBLICATION_PRECONDITION_FAILED'; end if;
  insert into public.amuhon_aozora_rights_publication_events(work_id,import_id,rights_facts_sha256,action,reason,actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_action,btrim(p_reason),p_actor) returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_publication_v1(text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_amuhon_aozora_rights_publication_v1(text,text,text,text) to service_role;

create or replace function public.record_amuhon_aozora_rights_technical_status_v1(
  p_work_id text, p_status text, p_reason text, p_verified_edition_sha256 text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; inserted_event_id bigint;
begin
  if p_status not in ('製本可能','要対応','未確認') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' or (p_status='製本可能' and coalesce(p_verified_edition_sha256,'') !~ '^[a-f0-9]{64}$') or (p_verified_edition_sha256 is not null and p_verified_edition_sha256 !~ '^[a-f0-9]{64}$') then raise exception 'RIGHTS_TECHNICAL_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  insert into public.amuhon_aozora_rights_technical_events(work_id,import_id,rights_facts_sha256,technical_status,reason,verified_edition_sha256,actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_status,btrim(p_reason),p_verified_edition_sha256,p_actor) returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_technical_status_v1(text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_amuhon_aozora_rights_technical_status_v1(text,text,text,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
