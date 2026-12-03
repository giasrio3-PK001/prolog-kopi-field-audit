-- Prolog Kopi Field Audit: stable crew_id text linkage and 90-day KPI foundation
-- Review and run manually in Supabase SQL Editor. No role or personnel changes.
begin;

alter table public.audits
  add column if not exists crew_id text;

-- Backfill legacy audits only where normalized crew name uniquely identifies one master crew.
-- Never use outlet or fuzzy matching to assign identity.
with unique_names as (
  select lower(trim(name)) normalized_name, min(crew_id) crew_id
  from public.crews
  group by lower(trim(name))
  having count(*)=1
)
update public.audits a
set crew_id=u.crew_id
from unique_names u
where a.crew_id is null
  and lower(trim(a.crew))=u.normalized_name;

-- Add FK if not already present.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.audits'::regclass
      and conname='audits_crew_id_fkey'
  ) then
    alter table public.audits
      add constraint audits_crew_id_fkey
      foreign key (crew_id) references public.crews(crew_id);
  end if;
end $$;

create index if not exists idx_audits_crew_id_date
  on public.audits(crew_id,audit_date desc);
create index if not exists idx_audits_date
  on public.audits(audit_date desc);

create or replace view public.crew_kpi_90d
with (security_invoker=true) as
with audit_base as (
  select
    a.*,
    case
      when nullif(trim(a.audit_group_id::text),'') is not null
        then 'GROUP:' || a.crew_id || ':' || a.audit_group_id::text
      else concat_ws('|',
        'LEGACY',
        a.crew_id,
        a.audit_date::text,
        coalesce(a.outlet,''),
        coalesce(a.auditor,'')
      )
    end as session_key
  from public.audits a
  where a.audit_date between current_date-interval '90 days' and current_date
    and a.crew_id is not null
),
crew_scores as (
  select
    crew_id,
    count(*) as total_indicator_ratings_90d,
    count(distinct session_key) as audit_session_count_90d,
    round(avg(score)::numeric,2) as avg_score_90d,
    min(audit_date) as first_audit_date_90d,
    max(audit_date) as last_audit_date_90d
  from audit_base
  group by crew_id
)
select
  c.crew_id,
  c.name as crew_name,
  c.position as master_position,
  c.status as master_status,
  ca.outlet as current_outlet,
  coalesce(s.audit_session_count_90d,0) as audit_session_count_90d,
  coalesce(s.total_indicator_ratings_90d,0) as total_indicator_ratings_90d,
  s.avg_score_90d,
  s.first_audit_date_90d,
  s.last_audit_date_90d,
  case
    when coalesce(s.audit_session_count_90d,0)<5 then 'INSUFFICIENT_DATA'
    when s.avg_score_90d<2.50 then 'REVIEW_DOWNWARD'
    when s.avg_score_90d>3.70 then 'PROMOTION_CANDIDATE'
    else 'MONITOR'
  end as recommendation
from public.crews c
left join lateral (
  select ca.outlet
  from public.crew_assignments ca
  where ca.crew_id=c.crew_id and ca.assignment_status='ACTIVE' and ca.end_date is null
  order by ca.start_date desc
  limit 1
) ca on true
left join crew_scores s on s.crew_id=c.crew_id;

create or replace view public.audit_crew_link_review
with (security_invoker=true) as
select
  a.id as audit_id,
  a.audit_date,
  a.audit_time,
  a.outlet,
  a.crew as audit_crew_name,
  a.crew_id,
  case
    when a.crew_id is not null then 'LINKED'
    when exists(select 1 from public.crews c where lower(trim(c.name))=lower(trim(a.crew))
      ) then 'NAME_MATCH_REVIEW'
    else 'NO_MATCH'
  end as link_status,
  (select count(*) from public.crews c where lower(trim(c.name))=lower(trim(a.crew)) ) as matching_crew_count
from public.audits a
where a.crew_id is null;

revoke all on public.crew_kpi_90d from anon;
revoke all on public.audit_crew_link_review from anon;
revoke all on public.crew_kpi_90d from authenticated;
revoke all on public.audit_crew_link_review from authenticated;
grant select on public.crew_kpi_90d to authenticated;
grant select on public.audit_crew_link_review to authenticated;

commit;
