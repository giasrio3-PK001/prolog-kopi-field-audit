-- READ ONLY: review proposed audit -> crew_id mapping before KPI migration.
-- Exact normalized name only. No data changes.

-- Summary: how many audit records can be uniquely mapped, ambiguous, or unmatched?
with name_counts as (
  select lower(trim(name)) normalized_name, count(*) matches
  from public.crews group by lower(trim(name))
),
audit_names as (
  select lower(trim(crew)) normalized_name, crew, count(*) audit_rows
  from public.audits group by lower(trim(crew)), crew
)
select
  case
    when coalesce(n.matches,0)=1 then 'UNIQUE_MATCH'
    when coalesce(n.matches,0)>1 then 'AMBIGUOUS'
    else 'NO_MATCH'
  end mapping_status,
  sum(a.audit_rows) audit_rows,
  count(*) distinct_audit_name_rows
from audit_names a
left join name_counts n on n.normalized_name=a.normalized_name
group by mapping_status
order by mapping_status;

-- Detail: exact normalized names with duplicate master records.
select lower(trim(name)) normalized_name, count(*) master_records,
       array_agg(crew_id order by crew_id) crew_ids,
       array_agg(position order by crew_id) positions,
       array_agg(status order by crew_id) statuses
from public.crews
group by lower(trim(name))
having count(*)>1
order by normalized_name;

-- Detail: audit names without a unique exact master-name match.
select a.crew audit_crew_name, count(*) audit_rows,
       count(distinct a.outlet) outlets_seen,
       min(a.audit_date) first_date, max(a.audit_date) last_date,
       coalesce(n.matches,0) master_name_matches
from public.audits a
left join (
  select lower(trim(name)) normalized_name,count(*) matches
  from public.crews group by lower(trim(name))
) n on n.normalized_name=lower(trim(a.crew))
where coalesce(n.matches,0)<>1
group by a.crew,n.matches
order by audit_rows desc,a.crew;

-- Proposed mapping preview for uniquely matched names only.
select a.id audit_id,a.audit_date,a.outlet,a.crew,
       c.crew_id proposed_crew_id,c.name master_name
from public.audits a
join public.crews c on lower(trim(c.name))=lower(trim(a.crew))
where a.crew_id is null
  and lower(trim(a.crew)) in (
    select lower(trim(name)) from public.crews
    group by lower(trim(name)) having count(*)=1
  )
order by a.audit_date desc,a.outlet,a.crew;
