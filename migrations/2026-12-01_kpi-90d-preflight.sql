-- Read-only preflight checks adapted to actual schema reported from Supabase.
-- No data changes.

-- 1) Confirm current columns.
select table_name, column_name, data_type
from information_schema.columns
where table_schema='public' and table_name in ('audits','crews')
order by table_name, ordinal_position;

-- 2) Duplicate normalized crew names and crew codes.
select lower(trim(name)) as normalized_name, count(*) as crew_records,
       array_agg(crew_id order by crew_id) as crew_codes,
       array_agg(position order by position) as positions,
       array_agg(status order by status) as statuses
from public.crews
group by lower(trim(name))
having count(*) > 1
order by crew_records desc, normalized_name;

-- 3) Audit crew names with no exact normalized match to master crews.
select a.crew as audit_crew_name, count(*) as audit_rows,
       min(a.audit_date) as first_date, max(a.audit_date) as last_date
from public.audits a
where not exists (
  select 1 from public.crews c
  where lower(trim(c.name))=lower(trim(a.crew))
)
group by a.crew
order by audit_rows desc, audit_crew_name;

-- 4) Audit crew names matching multiple master crew records.
select a.crew as audit_crew_name, count(*) as audit_rows,
       (select count(*) from public.crews c
        where lower(trim(c.name))=lower(trim(a.crew)) ) as matching_crew_records
from public.audits a
where (select count(*) from public.crews c
       where lower(trim(c.name))=lower(trim(a.crew))) > 1
group by a.crew
order by audit_rows desc, audit_crew_name;

-- 5) Last-90-day audit coverage summary.
select count(*) as audit_rows_90d,
       count(distinct lower(trim(crew))) as distinct_crew_names,
       min(audit_date) as first_audit_date,
       max(audit_date) as last_audit_date
from public.audits
where audit_date between current_date - interval '90 days' and current_date;

-- 6) Last-90-day audit coverage by outlet.
select outlet, count(*) as audit_rows,
       count(distinct lower(trim(crew))) as distinct_crew_names
from public.audits
where audit_date between current_date - interval '90 days' and current_date
group by outlet
order by audit_rows desc, outlet;
