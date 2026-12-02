-- PROLOG KOPI FIELD AUDIT
-- READ-ONLY verification: table grants, RLS, Storage policies, Realtime publication.
-- Target: DEVELOPMENT Supabase project only.
-- This script contains SELECT statements only. It does not change schema, data,
-- permissions, policies, Storage objects, or publication settings.

-- 1) Confirm the two audit tables exist and whether RLS is enabled.
with targets(table_name) as (
  values ('audits'), ('audit_sessions')
)
select
  t.table_name,
  (c.oid is not null) as table_exists,
  coalesce(c.relrowsecurity, false) as rls_enabled,
  coalesce(c.relforcerowsecurity, false) as rls_forced
from targets t
left join pg_class c
  on c.oid = to_regclass(format('public.%I', t.table_name))
order by t.table_name;

-- 2) Effective table privileges for authenticated and anon.
-- has_table_privilege includes privileges inherited through role membership
-- and PUBLIC grants, not just direct grants.
with targets(table_name) as (
  values ('audits'), ('audit_sessions')
),
grantees(role_name) as (
  values ('authenticated'), ('anon')
),
privileges(privilege_name) as (
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')
)
select
  t.table_name,
  g.role_name,
  p.privilege_name,
  case
    when c.oid is null then null
    else has_table_privilege(g.role_name, c.oid, p.privilege_name)
  end as effective_privilege,
  (c.oid is not null) as table_exists
from targets t
cross join grantees g
cross join privileges p
left join pg_class c
  on c.oid = to_regclass(format('public.%I', t.table_name))
order by t.table_name, g.role_name, p.privilege_name;

-- 3) All RLS policies currently attached to audits and audit_sessions.
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual as using_expression,
  with_check as check_expression
from pg_policies
where schemaname = 'public'
  and tablename in ('audits', 'audit_sessions')
order by tablename, policyname;

-- 4A) Confirm the audit-evidence bucket exists and inspect its configuration.
select
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
from storage.buckets
where id = 'audit-evidence';

-- 4B) Inspect Storage object policies.
-- Review DELETE policies in particular. The policy expression must scope deletion
-- to the intended bucket and authorized users; a DELETE policy for another bucket
-- is not sufficient for audit-evidence cleanup.
select
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual as using_expression,
  with_check as check_expression
from pg_policies
where schemaname = 'storage'
  and tablename = 'objects'
order by policyname;

-- 5A) Confirm the Supabase Realtime publication exists.
select
  pubname,
  puballtables,
  pubinsert,
  pubupdate,
  pubdelete,
  pubtruncate
from pg_publication
where pubname = 'supabase_realtime';

-- 5B) Confirm whether the app's audit tables are members of that publication.
with targets(table_name) as (
  values ('audits'), ('audit_sessions')
)
select
  t.table_name,
  (to_regclass(format('public.%I', t.table_name)) is not null) as table_exists,
  (pt.tablename is not null) as in_supabase_realtime
from targets t
left join pg_publication_tables pt
  on pt.pubname = 'supabase_realtime'
 and pt.schemaname = 'public'
 and pt.tablename = t.table_name
order by t.table_name;

-- 6) Verify the RPC and narrowly scoped Storage helper function security.
with targets(signature, expected_security_definer) as (
  values
    ('public.create_audit_session_with_indicators(jsonb,jsonb)', false),
    ('public.audit_evidence_object_is_unlinked(text)', true)
)
select
  t.signature,
  (p.oid is not null) as function_exists,
  p.prosecdef as security_definer,
  t.expected_security_definer,
  case when p.oid is null then null
       else has_function_privilege('authenticated', p.oid, 'EXECUTE') end as authenticated_can_execute,
  case when p.oid is null then null
       else has_function_privilege('anon', p.oid, 'EXECUTE') end as anon_can_execute
from targets t
left join pg_proc p
  on p.oid = to_regprocedure(t.signature)
order by t.signature;

-- Expected after the migrations:
-- create_audit_session_with_indicators: function_exists=true, security_definer=false,
--   authenticated_can_execute=true, anon_can_execute=false.
-- audit_evidence_object_is_unlinked: function_exists=true, security_definer=true,
--   authenticated_can_execute=true, anon_can_execute=false.
-- 7) Verify the deferred trigger that prevents an audit_sessions parent
-- row from committing without at least one child audits indicator row.
select
  (to_regclass('public.audit_sessions') is not null) as table_exists,
  exists (
    select 1
    from pg_trigger t
    where t.tgrelid = to_regclass('public.audit_sessions')
      and t.tgname = 'audit_sessions_require_indicators'
      and not t.tgisinternal
  ) as trigger_exists,
  (
    select t.tgdeferrable
    from pg_trigger t
    where t.tgrelid = to_regclass('public.audit_sessions')
      and t.tgname = 'audit_sessions_require_indicators'
      and not t.tgisinternal
    limit 1
  ) as trigger_is_deferrable,
  (
    select t.tginitdeferred
    from pg_trigger t
    where t.tgrelid = to_regclass('public.audit_sessions')
      and t.tgname = 'audit_sessions_require_indicators'
      and not t.tgisinternal
    limit 1
  ) as trigger_is_initially_deferred;

-- END: no database changes have been made.
