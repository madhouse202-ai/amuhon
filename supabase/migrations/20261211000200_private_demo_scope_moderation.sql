-- Private-only NG controls for the frozen initial-30-author test candidate scope.
-- This log is independent of commercial/public rights approval and never deletes orders or assets.
create table public.amuhon_private_demo_scope_decision_log (
  event_id bigint generated always as identity primary key,
  scope_type text not null check (scope_type in ('author', 'work')),
  subject_id text not null check (subject_id ~ '^[0-9]{1,12}$'),
  decision text not null check (decision in ('ng', 'restore')),
  reason text not null check (length(btrim(reason)) between 1 and 500 and reason !~ '[[:cntrl:]]'),
  actor_id uuid not null,
  created_at timestamptz not null default clock_timestamp()
);

alter table public.amuhon_private_demo_scope_decision_log owner to postgres;
alter table public.amuhon_private_demo_scope_decision_log enable row level security;
revoke all on public.amuhon_private_demo_scope_decision_log from public, anon, authenticated, service_role;
grant select on public.amuhon_private_demo_scope_decision_log to service_role;

create index amuhon_private_demo_scope_decision_log_latest_idx
  on public.amuhon_private_demo_scope_decision_log (scope_type, subject_id, event_id desc);

create function public.get_private_demo_scope_current_decisions()
returns table (
  scope_type text,
  subject_id text,
  decision text,
  reason text,
  actor_id uuid,
  event_id bigint,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select distinct on (log.scope_type, log.subject_id)
    log.scope_type, log.subject_id, log.decision, log.reason, log.actor_id, log.event_id, log.created_at
  from public.amuhon_private_demo_scope_decision_log as log
  order by log.scope_type, log.subject_id, log.event_id desc;
$$;
alter function public.get_private_demo_scope_current_decisions() owner to postgres;
revoke all on function public.get_private_demo_scope_current_decisions() from public, anon, authenticated, service_role;
grant execute on function public.get_private_demo_scope_current_decisions() to service_role;

create function public.record_private_demo_scope_decision(
  p_scope_type text,
  p_subject_id text,
  p_decision text,
  p_reason text,
  p_actor_id uuid
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  inserted_event_id bigint;
begin
  if p_scope_type is null or p_scope_type not in ('author', 'work') or
     p_subject_id is null or p_subject_id !~ '^[0-9]{1,12}$' or
     p_decision is null or p_decision not in ('ng', 'restore') or p_actor_id is null or
     p_reason is null or length(btrim(p_reason)) not between 1 and 500 or p_reason ~ '[[:cntrl:]]' then
    raise exception using errcode = '22023', message = 'private_demo_scope_decision_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtext('private_demo_scope'), hashtext(p_scope_type || ':' || p_subject_id));
  insert into public.amuhon_private_demo_scope_decision_log(scope_type, subject_id, decision, reason, actor_id)
    values (p_scope_type, p_subject_id, p_decision, btrim(p_reason), p_actor_id)
    returning event_id into inserted_event_id;
  return inserted_event_id;
end;
$$;
alter function public.record_private_demo_scope_decision(text, text, text, text, uuid) owner to postgres;
revoke all on function public.record_private_demo_scope_decision(text, text, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.record_private_demo_scope_decision(text, text, text, text, uuid) to service_role;

comment on table public.amuhon_private_demo_scope_decision_log is
  'Append-only owner-only test-scope NG/restore history. It does not assert public or commercial rights and does not delete orders or assets.';
