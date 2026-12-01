-- Read-only checks to review existing base-table RLS and privileges before applying KPI views.
-- Execute in Supabase SQL Editor. No changes are made.

-- A) RLS status on base tables and view objects, where present.
select n.nspname as schema_name, c.relname as object_name,
       c.relkind, c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as rls_forced,
       c.reloptions as view_options
from pg_class c
join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public'
  and c.relname in ('audits','crews','current_crew_assignments','crew_kpi_90d','audit_crew_link_review')
order by c.relname;

-- B) Existing RLS policies on base tables used by the KPI.
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname='public'
  and tablename in ('audits','crews')
order by tablename, policyname;

-- C) Object privileges for anon/authenticated on base tables and KPI views, if views exist.
select grantee, table_schema, table_name, privilege_type
from information_schema.role_table_grants
where table_schema='public'
  and table_name in ('audits','crews','crew_kpi_90d','audit_crew_link_review')
  and grantee in ('anon','authenticated')
order by table_name, grantee, privilege_type;

-- D) Verify role existence and current login context. This is informational only.
select current_user as sql_editor_role, session_user as session_role;
