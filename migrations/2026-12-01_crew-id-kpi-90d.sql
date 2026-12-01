-- Prolog Kopi Field Audit: crew-linked audit history and 90-day KPI groundwork
-- Apply manually in Supabase SQL Editor after reviewing the migration.
-- This migration does NOT alter role permissions or automatically force any role change.

begin;

alter table public.audits
  add column if not exists crew_id uuid references public.crews(id);

create index if not exists idx_audits_crew_id_date
  on public.audits (crew_id, audit_date desc);

create index if not exists idx_audits_audit_date
  on public.audits (audit_date desc);

-- Backfill only when crew name uniquely identifies exactly one master crew.
-- Ambiguous/unmatched rows remain NULL for manual review.
with unique_crew_names as (
  select lower(trim(name)) as normalized_name, min(id) as crew_id
  from public.crews
  group by lower(trim(name))
  having count(*) = 1
)
update public.audits a
set crew_id = u.crew_id
from unique_crew_names u
where a.crew_id is null
  and lower(trim(a.crew)) = u.normalized_name;

-- KPI view: aggregate only crew-linked audits within the last 90 days. Require at least 5 audit rows.
-- The result exposes coverage (audit count), and does not itself enact personnel decisions.
create or replace view public.crew_kpi_90d\nwith (security_invoker = true) as
select
  c.id as crew_id,
  c.crew_id as crew_code,
  c.name as crew_name,
  c.outlet as current_outlet,
  c.position as current_position,
  count(a.id) as audit_count_90d,
  round(avg(a.score)::numeric, 2) as avg_score_90d,
  min(a.audit_date) as first_audit_date_90d,
  max(a.audit_date) as last_audit_date_90d,
  case
    when count(a.id) < 5 then 'INSUFFICIENT_DATA'
    when avg(a.score) < 2.50 then 'REVIEW_DOWNWARD'
    when avg(a.score) > 3.70 then 'PROMOTION_CANDIDATE'
    else 'MONITOR'
  end as recommendation
from public.crews c
left join public.audits a
  on a.crew_id = c.id
 and a.audit_date >= current_date - interval '90 days'
 and a.audit_date <= current_date
group by c.id, c.crew_id, c.name, c.outlet, c.position;

-- Report unmatched/ambiguous legacy audit records for review.
create or replace view public.audit_crew_link_review\nwith (security_invoker = true) as
select
  a.id as audit_id,
  a.audit_date,
  a.outlet,
  a.crew as audit_crew_name,
  a.crew_id,
  case
    when a.crew_id is not null then 'LINKED'
    when exists (
      select 1 from public.crews c
      where lower(trim(c.name)) = lower(trim(a.crew))
    ) then 'AMBIGUOUS_OR_UNLINKED'
    else 'NO_MATCH'
  end as link_status,
  (select count(*) from public.crews c
   where lower(trim(c.name)) = lower(trim(a.crew))) as matching_crew_count
from public.audits a
where a.crew_id is null;

commit;
