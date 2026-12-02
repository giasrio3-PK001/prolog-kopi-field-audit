-- PROLOG KOPI FIELD AUDIT
-- Audit session hybrid design: READ-ONLY PREFLIGHT
-- Run in Supabase SQL Editor BEFORE any schema migration.
-- This script performs SELECT statements only. It does not alter data or schema.

-- 1) Confirm relevant live columns and data types.
select
  table_name,
  column_name,
  data_type,
  udt_name,
  is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('audits', 'audit_sessions')
order by table_name, ordinal_position;

-- 2) Confirm whether audit_group_id exists and its actual type.
select
  c.relname as table_name,
  a.attname as column_name,
  format_type(a.atttypid, a.atttypmod) as column_type,
  a.attnotnull as not_null
from pg_attribute a
join pg_class c on c.oid = a.attrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'audits'
  and a.attname in ('audit_group_id', 'crew_id')
  and a.attnum > 0
  and not a.attisdropped
order by a.attname;

-- 3) Overall historical distribution.
select
  count(*) as total_indicator_rows,
  count(*) filter (where nullif(trim(audit_group_id::text), '') is not null) as rows_with_group_id,
  count(*) filter (where nullif(trim(audit_group_id::text), '') is null) as legacy_rows_without_group_id,
  count(distinct audit_group_id) filter (where nullif(trim(audit_group_id::text), '') is not null) as distinct_group_ids
from public.audits;

-- 4) Inspect every non-null group for mixed session identity.
-- Any group with more than one value in a key identity field needs manual review.
select
  audit_group_id,
  count(*) as indicator_rows,
  count(distinct audit_date) as date_variants,
  count(distinct coalesce(audit_time::text, '<NULL>')) as time_variants,
  count(distinct coalesce(outlet, '<NULL>')) as outlet_variants,
  count(distinct coalesce(crew_id, '<NULL>')) as crew_id_variants,
  count(distinct coalesce(crew, '<NULL>')) as crew_name_variants,
  count(distinct coalesce(sop_code, '<NULL>')) as sop_variants,
  count(distinct coalesce(auditor, '<NULL>')) as auditor_variants,
  min(created_at) as first_created_at,
  max(created_at) as last_created_at
from public.audits
where nullif(trim(audit_group_id::text), '') is not null
group by audit_group_id
order by min(audit_date) desc, min(outlet), min(crew);

-- 5) List groups that are inconsistent and should NOT be migrated automatically.
with group_check as (
  select
    audit_group_id,
    count(*) as indicator_rows,
    count(distinct audit_date) as date_variants,
    count(distinct coalesce(audit_time::text, '<NULL>')) as time_variants,
    count(distinct coalesce(outlet, '<NULL>')) as outlet_variants,
    count(distinct coalesce(crew_id, '<NULL>')) as crew_id_variants,
    count(distinct coalesce(crew, '<NULL>')) as crew_name_variants,
    count(distinct coalesce(sop_code, '<NULL>')) as sop_variants,
    count(distinct coalesce(auditor, '<NULL>')) as auditor_variants
  from public.audits
  where nullif(trim(audit_group_id::text), '') is not null
  group by audit_group_id
)
select *
from group_check
where date_variants > 1
   or time_variants > 1
   or outlet_variants > 1
   or crew_id_variants > 1
   or crew_name_variants > 1
   or sop_variants > 1
   or auditor_variants > 1
order by audit_group_id;

-- 6) Inspect legacy rows without a group ID.
-- This is a diagnostic grouping only, NOT permission to merge these rows.
select
  audit_date,
  audit_time,
  outlet,
  crew,
  crew_id,
  sop_code,
  auditor,
  count(*) as indicator_rows,
  min(created_at) as first_created_at,
  max(created_at) as last_created_at,
  count(distinct finding) as finding_variants,
  count(distinct action) as action_variants,
  count(*) filter (where evidence_url is not null or evidence_urls is not null) as rows_with_evidence
from public.audits
where nullif(trim(audit_group_id::text), '') is null
group by audit_date, audit_time, outlet, crew, crew_id, sop_code, auditor
order by audit_date desc, outlet, crew, sop_code;

-- 7) Confirm current RLS state and policies for audits.
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('audits', 'audit_sessions');

select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('audits', 'audit_sessions')
order by tablename, policyname;

-- 8) Confirm existing constraints and indexes on audits.
select
  conname,
  contype,
  pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.audits'::regclass
order by conname;

select
  indexname,
  indexdef
from pg_indexes
where schemaname = 'public'
  and tablename = 'audits'
order by indexname;

-- END: no INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, or policy changes are performed.
