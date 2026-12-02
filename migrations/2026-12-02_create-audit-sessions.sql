-- PROLOG KOPI FIELD AUDIT
-- Migration: introduce parent audit_sessions while preserving existing audits.
-- Target branch: kpi-evaluasi-jabatan
-- IMPORTANT: Review this file before running it in Supabase. This file has NOT been
-- executed against the database by this commit.
--
-- Design:
-- - audit_sessions = one parent record per audit session (shared finding/action fields).
-- - audits = existing indicator-level records; existing rows and evidence remain in place.
-- - Existing 22 audit_group_id values are backfilled as parent IDs.
-- - The 65 legacy rows with NULL audit_group_id are intentionally NOT grouped or changed.
-- - Existing audits RLS policies are not modified.
--
-- Requires the live schema already inspected in preflight:
-- audits.audit_group_id UUID, audits.crew_id TEXT, crews(crew_id),
-- outlets(name), sops(code), outlet_access_assignments(user_id,outlet,is_active),
-- user_roles(user_id,role).

begin;

create table public.audit_sessions (
  id uuid primary key,
  audit_date date not null,
  audit_time time,
  outlet text not null references public.outlets(name),
  crew_id text references public.crews(crew_id),
  crew text not null,
  position text,
  shift text,
  sop_code text not null references public.sops(code),
  auditor text,
  main_finding text,
  main_root_cause text,
  main_root_cause_detail text,
  main_diagnosis_type text,
  main_action text,
  main_pic text,
  main_due_date date,
  main_follow_up text,
  priority text,
  record_origin text not null default 'APP',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.audit_sessions is
  'Parent record for one field-audit session. Indicator-level scores and evidence remain in public.audits.';
comment on column public.audit_sessions.id is
  'Uses the same UUID as audits.audit_group_id.';
comment on column public.audit_sessions.record_origin is
  'APP for sessions created by the app; LEGACY_GROUP for parent rows reconstructed from existing grouped audits.';

-- Reconstruct only the 22 already-identified, internally consistent groups.
-- Main finding/action fields are deliberately left NULL: legacy audits duplicated
-- shared form values per indicator, and we have not established a safe canonical value.
insert into public.audit_sessions (
  id, audit_date, audit_time, outlet, crew_id, crew, position, shift,
  sop_code, auditor, record_origin, created_at, updated_at
)
select
  g.audit_group_id,
  g.audit_date,
  g.audit_time,
  g.outlet,
  g.crew_id,
  g.crew,
  case when g.position_variants = 1 then g.position_value else null end,
  case when g.shift_variants = 1 then g.shift_value else null end,
  g.sop_code,
  g.auditor,
  'LEGACY_GROUP',
  g.first_created_at,
  g.last_created_at
from (
  select
    audit_group_id,
    min(audit_date) as audit_date,
    min(audit_time) as audit_time,
    min(outlet) as outlet,
    min(crew_id) as crew_id,
    min(crew) as crew,
    count(distinct coalesce(position, '<NULL>')) as position_variants,
    min(position) as position_value,
    count(distinct coalesce(shift, '<NULL>')) as shift_variants,
    min(shift) as shift_value,
    min(sop_code) as sop_code,
    min(auditor) as auditor,
    min(created_at) as first_created_at,
    max(updated_at) as last_created_at
  from public.audits
  where audit_group_id is not null
  group by audit_group_id
) g;

-- Link the existing grouped indicator rows to their new parent session.
-- No legacy NULL group IDs are changed.
alter table public.audits
  add constraint audits_audit_group_id_fkey
  foreign key (audit_group_id)
  references public.audit_sessions(id)
  on delete restrict;

create index idx_audit_sessions_audit_date
  on public.audit_sessions(audit_date desc);
create index idx_audit_sessions_outlet_date
  on public.audit_sessions(outlet, audit_date desc);
create index idx_audit_sessions_crew_id_date
  on public.audit_sessions(crew_id, audit_date desc);

-- Prevent direct table inserts from committing an orphan parent session.
-- The RPC inserts the parent and child indicators in one transaction; this
-- deferred constraint is checked only at transaction commit.
create or replace function public.enforce_audit_session_has_indicators()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_indicator_count integer;
begin
  select count(*)
    into v_indicator_count
  from public.audits a
  where a.audit_group_id = new.id;

  if v_indicator_count < 1 then
    raise exception 'An audit session must contain at least one indicator row';
  end if;

  return null;
end;
$$;

revoke all on function public.enforce_audit_session_has_indicators() from public;
grant execute on function public.enforce_audit_session_has_indicators() to authenticated;

create constraint trigger audit_sessions_require_indicators
after insert on public.audit_sessions
deferrable initially deferred
for each row
execute function public.enforce_audit_session_has_indicators();

-- New table access mirrors the current audits SELECT/INSERT access model.
-- Management roles: GM, OM, HR, SPV Area.
-- Outlet-scoped users: only their active assigned outlets.
alter table public.audit_sessions enable row level security;

create policy audit_sessions_select_secure
on public.audit_sessions
for select
to authenticated
using (
  exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and lower(trim(ur.role)) = any (array['gm','om','hr','spv_area'])
  )
  or exists (
    select 1
    from public.outlet_access_assignments oa
    where oa.user_id = auth.uid()
      and oa.outlet = audit_sessions.outlet
      and oa.is_active = true
  )
);

create policy audit_sessions_insert_secure
on public.audit_sessions
for insert
to authenticated
with check (
  exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and lower(trim(ur.role)) = any (array['gm','om','hr','spv_area'])
  )
  or exists (
    select 1
    from public.outlet_access_assignments oa
    where oa.user_id = auth.uid()
      and oa.outlet = audit_sessions.outlet
      and oa.is_active = true
  )
);

-- SECURITY INVOKER RPC and app reads run with the authenticated caller's
-- effective table privileges. Do not grant anon, UPDATE, or DELETE.
grant select, insert on table public.audit_sessions to authenticated;

-- audits is already in supabase_realtime. Add the new parent table only after
-- it exists; keep the publication's existing event configuration unchanged.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'audit_sessions'
  ) then
    alter publication supabase_realtime add table public.audit_sessions;
  end if;
end;
$$;

-- No UPDATE or DELETE policy/privilege is added. Existing audits policies are untouched.
-- App integration must insert audit_sessions first, then child audits using
-- the returned session id as audit_group_id.

commit;

-- Post-migration verification (run separately after successful migration):
-- 1) Expect 22 legacy parent rows initially:
-- select record_origin, count(*) from public.audit_sessions group by record_origin;
--
-- 2) Expect 81 grouped audit rows still linked and 65 legacy rows still NULL:
-- select
--   count(*) filter (where a.audit_group_id is not null) as linked_indicator_rows,
--   count(*) filter (where a.audit_group_id is null) as untouched_legacy_rows,
--   count(*) filter (where a.audit_group_id is not null and s.id is null) as orphaned_group_rows
-- from public.audits a
-- left join public.audit_sessions s on s.id = a.audit_group_id;
