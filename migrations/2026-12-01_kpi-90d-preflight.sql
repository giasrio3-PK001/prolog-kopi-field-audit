-- Read-only preflight checks for KPI migration. Run BEFORE the migration in Supabase SQL Editor.
-- Results are diagnostic only; this script makes no changes.

-- 1) Confirm required columns and table names exist.
select table_name, column_name, data_type
from information_schema.columns
where table_schema='public'
  and table_name in ('audits','crews')
  and column_name in ('id','crew_id','name','outlet','position','audit_date','crew','score')
order by table_name, column_name;

-- 2) Identify duplicate crew names that will not be automatically linked by the migration.
select lower(trim(name)) as normalized_name, count(*) as crew_records,
       array_agg(crew_id order by crew_id) as crew_codes,
       array_agg(outlet order by outlet) as outlets
from public.crews
group by lower(trim(name))
having count(*) > 1
order by crew_records desc, normalized_name;

-- 3) Audit names with no exact normalized match to a master crew.
select a.crew as audit_crew_name, count(*) as audit_rows,
       min(a.audit_date) as first_date, max(a.audit_date) as last_date
from public.audits a
where not exists (
  select 1 from public.crews c
  where lower(trim(c.name)) = lower(trim(a.crew))
)
group by a.crew
order by audit_rows desc, audit_crew_name;

-- 4) Audit names matching more than one master crew (ambiguous).
select a.crew as audit_crew_name, count(*) as audit_rows,
       (select count(*) from public.crews c
        where lower(trim(c.name))=lower(trim(a.crew)) ) as matching_crew_records
from public.audits a
where (select count(*) from public.crews c
       where lower(trim(c.name))=lower(trim(a.crew))) > 1
group by a.crew
order by audit_rows desc, audit_crew_name;

-- 5) KPI coverage summary over the last 90 days (current audit text matching only; no crew_id yet).
select count(*) as audit_rows_90d,
       count(distinct lower(trim(crew))) as distinct_crew_names,
       min(audit_date) as first_audit_date,
       max(audit_date) as last_audit_date
from public.audits
where audit_date between current_date - interval '90 days' and current_date;
