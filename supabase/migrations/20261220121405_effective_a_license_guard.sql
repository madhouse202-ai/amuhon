begin;

-- Effective A availability does not turn a work with surviving rights into a
-- permitted work. Keep the existing license-evidence check in the central
-- order, checkout, and PDF-worker gate while allowing eligible A works without
-- activating the common policy record.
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
