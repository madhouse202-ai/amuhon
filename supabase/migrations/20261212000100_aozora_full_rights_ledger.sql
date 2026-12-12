begin;

-- The v2 common policy is a new draft version. No legal/owner approval is
-- fabricated and the v1 row remains intact for audit history.
insert into public.amuhon_aozora_rights_policy_registry (
  policy_id, policy_version, definition_sha256, policy_status, legal_review_status,
  policy_definition, approved_by, approved_at, legal_reviewed_by, legal_reviewed_at,
  legal_review_evidence
) values (
  'AMUHON-AOZORA-COMMERCIAL-USE', '2.0.0',
  '0c1dd433a6f682b140453b75cb78c36ee2b67452035a1b36d7a8fef71f285103',
  'draft', 'unconfirmed',
  $policy${
    "schema":"amuhon-aozora-rights-policy/v1","policyId":"AMUHON-AOZORA-COMMERCIAL-USE","version":"2.0.0",
    "title":"青空文庫全作品の利用判定に関する共通基準案","status":"draft","legalReviewStatus":"unconfirmed",
    "approvedBy":null,"approvedAt":null,"legalReviewedBy":null,"legalReviewedAt":null,"legalReviewEvidence":null,
    "scope":["青空文庫公式拡充版CSVに掲載された全公開作品を判定台帳に登録する","台帳登録とサービス上の公開・販売は別に管理する"],
    "eligibilityCriteria":["作品と全関係者の公式著作権フラグが欠落・矛盾なく『なし』であればA（利用可能候補）とする","作品または関係者の公式著作権フラグに『あり』があり、対象利用をカバーする許諾根拠が記録されていなければC（現時点で利用許諾なし）とする","権利フラグ、人物、役割または作品識別情報が欠落・未知・矛盾する場合はB（要確認）とする","共著、翻訳、編者等の役割だけを理由にBまたはCにしない。各関係者の権利情報を個別に評価する","Aは機械判定上の利用可能候補であり、正式な販売承認ではない","Aの自動承認は、この共通基準の法務確認・運営承認が記録され有効な場合に限る","サービス公開には別個の公開操作、技術確認、未停止状態が必要"],
    "individualReviewConditions":["権利フラグ、関係者、役割または作品識別情報に欠落・未知・矛盾がある","第三者の文章・図版、編集・校訂物、翻案その他CSVだけでは確認できない独立の権利がある","著作権が存続する関係者について、対象利用を許す根拠資料を確認する必要がある","公式カタログと採用本文版の対応関係に差がある"],
    "exclusionConditions":["著作権が存続する関係者について対象利用をカバーする許諾根拠が確認できない場合はCとし、利用を許可しない"],
    "humanReviewRequirements":["公式CSVのフラグは台帳の機械判定に使用し、CSVだけで第三者素材や採用本文版の一致を確定しない","共通基準自体の法務確認と運営者承認が完了するまでは有効化しない","Bの個別判定は運営者が根拠を記録する。弁護士の作品別承認は一律要件としない","販売承認と公開状態を別々に保持し、基準の有効化で自動的に全作品を公開しない"],
    "references":[{"title":"青空文庫収録ファイルの取り扱い規準","url":"https://www.aozora.gr.jp/guide/kijyunn.html","purpose":"収録ファイルの利用条件、出典表示、翻訳者等の権利確認"},{"title":"青空文庫の作業マニュアル","url":"https://www.aozora.gr.jp/aozora-manual/","purpose":"著作権状態、入力・校正・底本等の書誌情報確認"},{"title":"青空文庫の書架情報・著作権フラグについて","url":"https://www.aozora.gr.jp/soramoyou/soramoyou2023.html","purpose":"公式CSVの著作権フラグの意味を確認"}],
    "attributionRule":"青空文庫由来であることと作品ごとの出典情報を保持・表示し、青空文庫の承認・関与を示す表現はしない。","maxBatchSize":50
  }$policy$::jsonb,
  null, null, null, null, null
) on conflict (policy_id, policy_version) do nothing;

do $$
begin
  if not exists (
    select 1 from public.amuhon_aozora_rights_policy_registry
    where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
      and policy_version = '2.0.0'
      and definition_sha256 = '0c1dd433a6f682b140453b75cb78c36ee2b67452035a1b36d7a8fef71f285103'
      and policy_status = 'draft' and legal_review_status = 'unconfirmed'
      and approved_by is null and approved_at is null
      and legal_reviewed_by is null and legal_reviewed_at is null
      and legal_review_evidence is null
  ) then raise exception 'AOZORA_RIGHTS_DRAFT_V2_MISMATCH'; end if;
end;
$$;

create table if not exists public.amuhon_aozora_rights_catalog_imports (
  import_id uuid primary key,
  source_url text not null check (source_url = 'https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip'),
  source_csv_name text not null check (length(btrim(source_csv_name)) between 1 and 200),
  source_fetched_at timestamptz not null,
  source_sha256 text not null check (source_sha256 ~ '^[a-f0-9]{64}$'),
  source_row_count integer not null check (source_row_count between 1 and 1000000),
  work_count integer not null check (work_count between 1 and 100000),
  person_count integer not null check (person_count between 1 and 100000),
  party_relation_count integer not null check (party_relation_count between 1 and 1000000),
  source_date text not null check (source_date ~ '^\d{4}-\d{2}-\d{2}$'),
  state text not null check (state in ('loading', 'ready', 'current', 'superseded')),
  created_at timestamptz not null default clock_timestamp(),
  activated_at timestamptz
);
create unique index if not exists amuhon_aozora_rights_one_current_import
  on public.amuhon_aozora_rights_catalog_imports(state) where state = 'current';
create unique index if not exists amuhon_aozora_rights_import_digest
  on public.amuhon_aozora_rights_catalog_imports(source_sha256);

create table if not exists public.amuhon_aozora_rights_catalog_works (
  import_id uuid not null references public.amuhon_aozora_rights_catalog_imports(import_id) on delete restrict,
  work_id text not null check (work_id ~ '^[0-9]{1,12}$'),
  title text not null check (length(btrim(title)) between 1 and 1000),
  author text not null,
  author_person_ids text[] not null default '{}',
  author_birth_dates text[] not null default '{}',
  author_death_dates text[] not null default '{}',
  contributors jsonb not null check (jsonb_typeof(contributors) = 'array'),
  source_metadata jsonb not null check (jsonb_typeof(source_metadata) = 'object'),
  card_url text not null,
  text_url text not null,
  xhtml_url text not null,
  base_information text not null,
  work_copyright_flags text[] not null,
  missing_work_flag_rows integer not null check (missing_work_flag_rows >= 0),
  person_copyright_flags text[] not null,
  missing_person_flag_rows integer not null check (missing_person_flag_rows >= 0),
  incomplete_contributor_rows integer not null check (incomplete_contributor_rows >= 0),
  catalog_issues text[] not null default '{}',
  official_classification text not null check (official_classification in ('著作権あり', '著作権なし', '不明')),
  automatic_classification text not null check (automatic_classification in ('A', 'B', 'C')),
  automatic_reasons text[] not null,
  technical_status text not null check (technical_status in ('製本可能', '要対応', '未確認')),
  technical_reasons text[] not null,
  verified_edition_sha256 text check (verified_edition_sha256 is null or verified_edition_sha256 ~ '^[a-f0-9]{64}$'),
  old_initial30_classification text check (old_initial30_classification is null or old_initial30_classification in ('A', 'B', 'C')),
  is_initial30 boolean not null default false,
  is_translation boolean not null default false,
  distinct_author_count integer not null check (distinct_author_count >= 0),
  other_role_count integer not null check (other_role_count >= 0),
  rights_facts_sha256 text not null check (rights_facts_sha256 ~ '^[a-f0-9]{64}$'),
  source_data jsonb not null check (jsonb_typeof(source_data) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (import_id, work_id)
);
create index if not exists amuhon_aozora_rights_work_title_idx
  on public.amuhon_aozora_rights_catalog_works(import_id, lower(title));
create index if not exists amuhon_aozora_rights_work_author_idx
  on public.amuhon_aozora_rights_catalog_works(import_id, lower(author));
create index if not exists amuhon_aozora_rights_work_class_idx
  on public.amuhon_aozora_rights_catalog_works(import_id, automatic_classification, work_id);

create table if not exists public.amuhon_aozora_rights_catalog_parties (
  import_id uuid not null,
  work_id text not null,
  relation_ordinal integer not null check (relation_ordinal > 0),
  person_id text,
  person_name text not null,
  role text not null,
  birth_date text not null,
  death_date text not null,
  person_copyright_flag text not null,
  relation_row_count integer not null check (relation_row_count > 0),
  primary key (import_id, work_id, relation_ordinal),
  foreign key (import_id, work_id)
    references public.amuhon_aozora_rights_catalog_works(import_id, work_id) on delete restrict
);
create index if not exists amuhon_aozora_rights_party_person_idx
  on public.amuhon_aozora_rights_catalog_parties(import_id, person_id, role);
create index if not exists amuhon_aozora_rights_party_name_idx
  on public.amuhon_aozora_rights_catalog_parties(import_id, lower(person_name));

create table if not exists public.amuhon_aozora_rights_manual_decision_events (
  event_id bigint generated always as identity primary key,
  work_id text not null check (work_id ~ '^[0-9]{1,12}$'),
  import_id uuid not null references public.amuhon_aozora_rights_catalog_imports(import_id) on delete restrict,
  rights_facts_sha256 text not null check (rights_facts_sha256 ~ '^[a-f0-9]{64}$'),
  decision text not null check (decision in ('A', 'B', 'C')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  evidence_reference text not null check (length(btrim(evidence_reference)) between 1 and 2000),
  license_reference text check (license_reference is null or length(btrim(license_reference)) between 1 and 2000),
  actor text not null check (actor ~ '^[0-9a-f-]{36}$'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (import_id, work_id)
    references public.amuhon_aozora_rights_catalog_works(import_id, work_id) on delete restrict
);
create index if not exists amuhon_aozora_rights_manual_latest_idx
  on public.amuhon_aozora_rights_manual_decision_events(work_id, event_id desc);

create table if not exists public.amuhon_aozora_rights_approval_events (
  event_id bigint generated always as identity primary key,
  work_id text not null,
  import_id uuid not null,
  rights_facts_sha256 text not null check (rights_facts_sha256 ~ '^[a-f0-9]{64}$'),
  action text not null check (action in ('approve', 'suspend', 'revoke')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  evidence_reference text not null check (length(btrim(evidence_reference)) between 1 and 2000),
  license_reference text check (license_reference is null or length(btrim(license_reference)) between 1 and 2000),
  policy_id text not null,
  policy_version text not null,
  actor text not null check (actor ~ '^[0-9a-f-]{36}$'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (import_id, work_id)
    references public.amuhon_aozora_rights_catalog_works(import_id, work_id) on delete restrict,
  foreign key (policy_id, policy_version)
    references public.amuhon_aozora_rights_policy_registry(policy_id, policy_version) on delete restrict
);
create index if not exists amuhon_aozora_rights_approval_latest_idx
  on public.amuhon_aozora_rights_approval_events(work_id, event_id desc);

create table if not exists public.amuhon_aozora_rights_publication_events (
  event_id bigint generated always as identity primary key,
  work_id text not null,
  import_id uuid not null,
  rights_facts_sha256 text not null check (rights_facts_sha256 ~ '^[a-f0-9]{64}$'),
  action text not null check (action in ('publish', 'unpublish', 'suspend')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  actor text not null check (actor ~ '^[0-9a-f-]{36}$'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (import_id, work_id)
    references public.amuhon_aozora_rights_catalog_works(import_id, work_id) on delete restrict
);
create index if not exists amuhon_aozora_rights_publication_latest_idx
  on public.amuhon_aozora_rights_publication_events(work_id, event_id desc);

create table if not exists public.amuhon_aozora_rights_technical_events (
  event_id bigint generated always as identity primary key,
  work_id text not null,
  import_id uuid not null,
  rights_facts_sha256 text not null check (rights_facts_sha256 ~ '^[a-f0-9]{64}$'),
  technical_status text not null check (technical_status in ('製本可能', '要対応', '未確認')),
  reason text not null check (length(btrim(reason)) between 1 and 2000),
  verified_edition_sha256 text check (verified_edition_sha256 is null or verified_edition_sha256 ~ '^[a-f0-9]{64}$'),
  actor text not null check (actor ~ '^[0-9a-f-]{36}$'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (import_id, work_id)
    references public.amuhon_aozora_rights_catalog_works(import_id, work_id) on delete restrict,
  check (technical_status <> '製本可能' or verified_edition_sha256 is not null)
);
create index if not exists amuhon_aozora_rights_technical_latest_idx
  on public.amuhon_aozora_rights_technical_events(work_id, event_id desc);

create or replace function public._amuhon_aozora_rights_append_only_v1()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  raise exception 'AOZORA_RIGHTS_HISTORY_APPEND_ONLY';
end;
$$;
revoke all on function public._amuhon_aozora_rights_append_only_v1() from public, anon, authenticated, service_role;

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'amuhon_aozora_rights_manual_decision_events',
    'amuhon_aozora_rights_approval_events',
    'amuhon_aozora_rights_publication_events',
    'amuhon_aozora_rights_technical_events'
  ] loop
    execute format('drop trigger if exists %I on public.%I', table_name || '_append_only', table_name);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public._amuhon_aozora_rights_append_only_v1()', table_name || '_append_only', table_name);
  end loop;
end;
$$;

alter table public.amuhon_aozora_rights_catalog_imports enable row level security;
alter table public.amuhon_aozora_rights_catalog_works enable row level security;
alter table public.amuhon_aozora_rights_catalog_parties enable row level security;
alter table public.amuhon_aozora_rights_manual_decision_events enable row level security;
alter table public.amuhon_aozora_rights_approval_events enable row level security;
alter table public.amuhon_aozora_rights_publication_events enable row level security;
alter table public.amuhon_aozora_rights_technical_events enable row level security;
revoke all on public.amuhon_aozora_rights_catalog_imports, public.amuhon_aozora_rights_catalog_works,
  public.amuhon_aozora_rights_catalog_parties, public.amuhon_aozora_rights_manual_decision_events,
  public.amuhon_aozora_rights_approval_events, public.amuhon_aozora_rights_publication_events,
  public.amuhon_aozora_rights_technical_events from public, anon, authenticated, service_role;
grant select, insert on public.amuhon_aozora_rights_catalog_imports to service_role;
grant select, insert, update on public.amuhon_aozora_rights_catalog_works to service_role;
grant select, insert, update on public.amuhon_aozora_rights_catalog_parties to service_role;
revoke all on sequence public.amuhon_aozora_rights_manual_decision_events_event_id_seq,
  public.amuhon_aozora_rights_approval_events_event_id_seq,
  public.amuhon_aozora_rights_publication_events_event_id_seq,
  public.amuhon_aozora_rights_technical_events_event_id_seq from public, anon, authenticated, service_role;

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
  select work.* into target
    from public.amuhon_aozora_rights_catalog_works as work
    join public.amuhon_aozora_rights_catalog_imports as import on import.import_id = work.import_id
   where work.work_id = p_work_id and import.state = 'current';
  if not found then return jsonb_build_object('found', false, 'canUse', false); end if;

  select policy_version into active_policy_version
    from public.amuhon_aozora_rights_policy_registry
   where policy_id = 'AMUHON-AOZORA-COMMERCIAL-USE'
     and policy_version = '2.0.0'
     and policy_status = 'active' and legal_review_status = 'confirmed'
   order by policy_version desc limit 1;
  active_policy := found;

  select * into manual_event from public.amuhon_aozora_rights_manual_decision_events
   where work_id = target.work_id order by event_id desc limit 1;
  if found and manual_event.import_id = target.import_id and manual_event.rights_facts_sha256 = target.rights_facts_sha256 then
    effective_class := manual_event.decision;
    has_permission := nullif(btrim(manual_event.license_reference), '') is not null;
  else
    effective_class := target.automatic_classification;
  end if;

  select * into approval_event from public.amuhon_aozora_rights_approval_events
   where work_id = target.work_id order by event_id desc limit 1;
  if active_policy and effective_class = 'A' and (
       not found or (approval_event.import_id = target.import_id and
       approval_event.rights_facts_sha256 = target.rights_facts_sha256 and
       approval_event.policy_version = active_policy_version and approval_event.action = 'approve')
     ) and (not ('あり' = any(target.work_copyright_flags) or 'あり' = any(target.person_copyright_flags)) or has_permission) then
    approval_status := '承認済み';
  elsif found and approval_event.import_id = target.import_id and
        approval_event.rights_facts_sha256 = target.rights_facts_sha256 and
        approval_event.action in ('suspend', 'revoke') then
    approval_status := '承認停止';
  end if;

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
    'found', true, 'workId', target.work_id,
    'automaticClass', target.automatic_classification, 'effectiveClass', effective_class,
    'officialClassification', target.official_classification,
    'technicalStatus', effective_technical,
    'formalApprovalStatus', approval_status, 'publicationStatus', publication_status,
    'manualStop', stopped, 'policyActive', active_policy,
    'factsCurrent', (target.import_id = (select import_id from public.amuhon_aozora_rights_catalog_imports where state = 'current')),
    'verifiedEditionSha256', effective_edition_sha,
    'canUse', active_policy and approval_status = '承認済み' and publication_status = '公開中'
      and not stopped and effective_technical = '製本可能' and effective_edition_sha is not null
  );
end;
$$;
revoke all on function public._amuhon_aozora_rights_state_v1(text) from public, anon, authenticated, service_role;

create or replace function public.activate_amuhon_aozora_rights_catalog_import_v1(p_import_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_imports%rowtype; work_count integer; party_count integer;
begin
  select * into target from public.amuhon_aozora_rights_catalog_imports where import_id = p_import_id for update;
  if not found or target.state not in ('loading', 'ready') then raise exception 'AOZORA_IMPORT_STATE_INVALID'; end if;
  select count(*) into work_count from public.amuhon_aozora_rights_catalog_works where import_id = p_import_id;
  select count(*) into party_count from public.amuhon_aozora_rights_catalog_parties where import_id = p_import_id;
  if work_count <> target.work_count or party_count <> target.party_relation_count then raise exception 'AOZORA_IMPORT_COUNT_MISMATCH'; end if;
  if exists (select 1 from public.amuhon_aozora_rights_catalog_works where import_id = p_import_id and (array_length(work_copyright_flags, 1) is null or array_length(person_copyright_flags, 1) is null)) then
    raise exception 'AOZORA_IMPORT_FLAGS_MISSING';
  end if;
  update public.amuhon_aozora_rights_catalog_imports set state = 'superseded' where state = 'current';
  update public.amuhon_aozora_rights_catalog_imports set state = 'current', activated_at = clock_timestamp() where import_id = p_import_id;
  return jsonb_build_object('activated', true, 'workCount', work_count, 'partyRelationCount', party_count);
end;
$$;
revoke all on function public.activate_amuhon_aozora_rights_catalog_import_v1(uuid) from public, anon, authenticated;
grant execute on function public.activate_amuhon_aozora_rights_catalog_import_v1(uuid) to service_role;

create or replace function public.get_amuhon_admin_aozora_rights_ledger_v1(
  p_query text default '', p_classification text default null, p_initial30 boolean default null,
  p_translation boolean default null, p_coauthored boolean default null,
  p_limit integer default 50, p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  target_import uuid;
  safe_query text := left(btrim(coalesce(p_query, '')), 120);
  safe_limit integer := least(greatest(coalesce(p_limit, 50), 1), 500);
  safe_offset integer := least(greatest(coalesce(p_offset, 0), 0), 1000000);
  items jsonb;
  total_count bigint;
begin
  if p_classification is not null and p_classification not in ('A', 'B', 'C') then raise exception 'RIGHTS_FILTER_INVALID'; end if;
  select import_id into target_import from public.amuhon_aozora_rights_catalog_imports where state = 'current';
  if target_import is null then return jsonb_build_object('items', '[]'::jsonb, 'total', 0, 'import', null); end if;
  with matched as (
    select work.*
      from public.amuhon_aozora_rights_catalog_works as work
     where work.import_id = target_import
       and (safe_query = '' or strpos(lower(work.title), lower(safe_query)) > 0 or strpos(lower(work.author), lower(safe_query)) > 0 or exists (
         select 1 from public.amuhon_aozora_rights_catalog_parties party
          where party.import_id = work.import_id and party.work_id = work.work_id and strpos(lower(party.person_name), lower(safe_query)) > 0
       ))
       and (p_classification is null or (public._amuhon_aozora_rights_state_v1(work.work_id) ->> 'effectiveClass') = p_classification)
       and (p_initial30 is null or work.is_initial30 = p_initial30)
       and (p_translation is null or work.is_translation = p_translation)
       and (p_coauthored is null or (work.distinct_author_count > 1) = p_coauthored)
  ), counted as (select count(*)::bigint as total from matched)
  select counted.total,
    coalesce((select jsonb_agg(jsonb_build_object(
      'workId', page.work_id, 'title', page.title, 'author', page.author,
      'authorDeathDates', page.author_death_dates, 'cardUrl', page.card_url,
      'textUrl', page.text_url, 'xhtmlUrl', page.xhtml_url,
      'officialClassification', page.official_classification,
      'workCopyrightFlags', page.work_copyright_flags,
      'personCopyrightFlags', page.person_copyright_flags,
      'automaticClass', page.automatic_classification, 'automaticReasons', page.automatic_reasons,
      'technicalStatus', (public._amuhon_aozora_rights_state_v1(page.work_id) ->> 'technicalStatus'),
      'formalApprovalStatus', (public._amuhon_aozora_rights_state_v1(page.work_id) ->> 'formalApprovalStatus'),
      'publicationStatus', (public._amuhon_aozora_rights_state_v1(page.work_id) ->> 'publicationStatus'),
      'effectiveClass', (public._amuhon_aozora_rights_state_v1(page.work_id) ->> 'effectiveClass'),
      'manualStop', (public._amuhon_aozora_rights_state_v1(page.work_id) ->> 'manualStop')::boolean,
      'isInitial30', page.is_initial30, 'isTranslation', page.is_translation,
      'oldInitial30Class', page.old_initial30_classification,
      'distinctAuthorCount', page.distinct_author_count, 'otherRoleCount', page.other_role_count,
      'rightsFactsSha256', page.rights_facts_sha256, 'baseInformation', page.base_information,
      'sourceData', page.source_data, 'contributors', page.contributors,
      'parties', (select coalesce(jsonb_agg(jsonb_build_object('personId', party.person_id, 'name', party.person_name, 'role', party.role, 'birthDate', party.birth_date, 'deathDate', party.death_date, 'copyrightFlag', party.person_copyright_flag) order by party.relation_ordinal), '[]'::jsonb)
        from public.amuhon_aozora_rights_catalog_parties party where party.import_id = page.import_id and party.work_id = page.work_id),
      'latestDecision', (select jsonb_build_object('decision', event.decision, 'reason', event.reason, 'evidenceReference', event.evidence_reference, 'licenseReference', event.license_reference, 'stale', event.import_id <> page.import_id or event.rights_facts_sha256 <> page.rights_facts_sha256, 'createdAt', event.created_at)
        from public.amuhon_aozora_rights_manual_decision_events event where event.work_id = page.work_id order by event.event_id desc limit 1),
      'history', (select coalesce(jsonb_agg(jsonb_build_object('kind', event.kind, 'action', event.action, 'reason', event.reason, 'evidenceReference', event.evidence_reference, 'createdAt', event.created_at, 'stale', event.stale) order by event.created_at desc), '[]'::jsonb)
        from (
          select '判定'::text kind, decision::text action, reason, evidence_reference, created_at, import_id <> page.import_id or rights_facts_sha256 <> page.rights_facts_sha256 stale from public.amuhon_aozora_rights_manual_decision_events where work_id = page.work_id
          union all
          select '承認', action, reason, evidence_reference, created_at, import_id <> page.import_id or rights_facts_sha256 <> page.rights_facts_sha256 from public.amuhon_aozora_rights_approval_events where work_id = page.work_id
          union all
          select '公開', action, reason, null::text, created_at, import_id <> page.import_id or rights_facts_sha256 <> page.rights_facts_sha256 from public.amuhon_aozora_rights_publication_events where work_id = page.work_id
          union all
          select '技術', technical_status, reason, null::text, created_at, import_id <> page.import_id or rights_facts_sha256 <> page.rights_facts_sha256 from public.amuhon_aozora_rights_technical_events where work_id = page.work_id
          union all
          select '利用停止', action, reason, null::text, created_at, false from public.amuhon_work_rights_manual_stop_events where work_id = page.work_id
        ) event),
      'sourceUrl', page.card_url, 'acquiredDate', page.source_data ->> 'sourceDate'
    ) order by page.title, page.work_id)
      from (select * from matched order by title, work_id limit safe_limit offset safe_offset) page), '[]'::jsonb)
  into total_count, items from counted;
  return jsonb_build_object('items', items, 'total', total_count, 'importId', target_import);
end;
$$;
revoke all on function public.get_amuhon_admin_aozora_rights_ledger_v1(text, text, boolean, boolean, boolean, integer, integer) from public, anon, authenticated;
grant execute on function public.get_amuhon_admin_aozora_rights_ledger_v1(text, text, boolean, boolean, boolean, integer, integer) to service_role;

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

create or replace function public.record_amuhon_aozora_rights_approval_v1(
  p_work_id text, p_action text, p_reason text, p_evidence_reference text,
  p_license_reference text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; current_policy record; state jsonb; inserted_event_id bigint;
begin
  if p_action not in ('approve','suspend','revoke') or length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or length(btrim(coalesce(p_evidence_reference,''))) not between 1 and 2000 or coalesce(p_actor,'') !~ '^[0-9a-f-]{36}$' then raise exception 'RIGHTS_APPROVAL_INPUT_INVALID'; end if;
  select work.* into target from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=p_work_id and imp.state='current';
  if not found then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  select policy_id, policy_version into current_policy from public.amuhon_aozora_rights_policy_registry where policy_id='AMUHON-AOZORA-COMMERCIAL-USE' and policy_version='2.0.0' and policy_status='active' and legal_review_status='confirmed' order by policy_version desc limit 1;
  if p_action='approve' and not found then raise exception 'RIGHTS_COMMON_POLICY_NOT_ACTIVE'; end if;
  state := public._amuhon_aozora_rights_state_v1(p_work_id);
  if p_action='approve' and state ->> 'effectiveClass' <> 'A' then raise exception 'RIGHTS_WORK_NOT_CLASS_A'; end if;
  if p_action='approve' and (('あり'=any(target.work_copyright_flags)) or ('あり'=any(target.person_copyright_flags))) and nullif(btrim(p_license_reference),'') is null then raise exception 'RIGHTS_APPROVAL_REQUIRES_LICENSE'; end if;
  insert into public.amuhon_aozora_rights_approval_events(work_id, import_id, rights_facts_sha256, action, reason, evidence_reference, license_reference, policy_id, policy_version, actor)
  values(target.work_id,target.import_id,target.rights_facts_sha256,p_action,btrim(p_reason),btrim(p_evidence_reference),nullif(btrim(p_license_reference),''),'AMUHON-AOZORA-COMMERCIAL-USE',coalesce(current_policy.policy_version,'2.0.0'),p_actor)
  returning event_id into inserted_event_id;
  return jsonb_build_object('saved',true,'eventId',inserted_event_id);
end;
$$;
revoke all on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.record_amuhon_aozora_rights_approval_v1(text,text,text,text,text,text) to service_role;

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

create or replace function public.set_amuhon_aozora_rights_manual_stop_v1(
  p_work_id text, p_action text, p_reason text, p_actor text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare target public.amuhon_aozora_rights_catalog_works%rowtype; result jsonb;
begin
  if length(btrim(coalesce(p_reason,''))) not between 1 and 2000 or p_action not in ('stop','resume') then raise exception 'RIGHTS_STOP_INPUT_INVALID'; end if;
  if not exists (select 1 from public.amuhon_aozora_rights_catalog_works work join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id where work.work_id=p_work_id and imp.state='current') then raise exception 'RIGHTS_WORK_NOT_FOUND'; end if;
  result := public.set_amuhon_work_rights_manual_stop_v1(p_work_id,p_action,p_reason,p_actor);
  return jsonb_build_object('saved',true,'state',result);
end;
$$;
revoke all on function public.set_amuhon_aozora_rights_manual_stop_v1(text,text,text,text) from public, anon, authenticated;
grant execute on function public.set_amuhon_aozora_rights_manual_stop_v1(text,text,text,text) to service_role;

create or replace function public.get_amuhon_public_aozora_rights_work_ids_v1()
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('workId', work.work_id, 'factsSha256', work.rights_facts_sha256) order by work.work_id), '[]'::jsonb)
    from public.amuhon_aozora_rights_catalog_works work
    join public.amuhon_aozora_rights_catalog_imports imp on imp.import_id=work.import_id and imp.state='current'
   where (public._amuhon_aozora_rights_state_v1(work.work_id) ->> 'canUse')::boolean is true;
$$;
revoke all on function public.get_amuhon_public_aozora_rights_work_ids_v1() from public, anon, authenticated;
grant execute on function public.get_amuhon_public_aozora_rights_work_ids_v1() to service_role;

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
       target_work ->> 'sourceSha256' is distinct from state ->> 'verifiedEditionSha256' then return false; end if;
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

create or replace function public.check_amuhon_works_commercial_rights_v1(p_works jsonb)
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case when public._amuhon_book_works_rights_approved_v1(p_works, false) then
    jsonb_build_object('approved', true,
      'notices', coalesce((select jsonb_agg(jsonb_build_object('workId', item.work ->> 'id', 'sourceSha256', item.work ->> 'sourceSha256',
        'conditions', 'このファイルは、インターネットの図書館、青空文庫（https://www.aozora.gr.jp/）で作られました。入力、校正、制作にあたったのは、ボランティアの皆さんです。') order by item.ordinality)
        from jsonb_array_elements(p_works) with ordinality item(work, ordinality)), '[]'::jsonb))
    else jsonb_build_object('approved', false, 'notices', '[]'::jsonb) end;
$$;
revoke all on function public.check_amuhon_works_commercial_rights_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.check_amuhon_works_commercial_rights_v1(jsonb) to service_role;

comment on table public.amuhon_aozora_rights_catalog_works is
  'Versioned official Aozora catalog rights ledger. Automatic classification, technical readiness, formal approval, and service publication are separate; new imports never delete operator event history.';
comment on table public.amuhon_aozora_rights_manual_decision_events is
  'Append-only operator decisions distinct from automatic classification. Decisions are tied to a catalog import and facts digest; stale events remain visible after catalog refresh.';
comment on table public.amuhon_aozora_rights_approval_events is
  'Append-only formal approval state. Approval is blocked until an active, legally confirmed common policy exists.';
comment on table public.amuhon_aozora_rights_publication_events is
  'Append-only service publication state, separate from rights classification and formal approval.';

notify pgrst, 'reload schema';
commit;
