-- PROLOG KOPI FIELD AUDIT
-- Atomic RPC for creating one audit session and all its indicator rows.
-- Apply only AFTER 2026-12-02_create-audit-sessions.sql has been reviewed and applied.
-- SECURITY INVOKER: existing RLS policies on audit_sessions and audits remain effective.
-- The function does not create coaching_actions automatically.

begin;

create or replace function public.create_audit_session_with_indicators(
  p_session jsonb,
  p_indicators jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_session_id uuid;
  v_session public.audit_sessions%rowtype;
  v_indicator_count integer;
  v_inserted_count integer;
  v_audits jsonb;
begin
  if p_session is null or jsonb_typeof(p_session) <> 'object' then
    raise exception 'p_session must be a JSON object';
  end if;

  if p_indicators is null or jsonb_typeof(p_indicators) <> 'array' then
    raise exception 'p_indicators must be a JSON array';
  end if;

  v_indicator_count := jsonb_array_length(p_indicators);
  if v_indicator_count < 1 then
    raise exception 'At least one rated indicator is required';
  end if;

  v_session_id := coalesce(nullif(p_session->>'id', '')::uuid, gen_random_uuid());

  insert into public.audit_sessions (
    id, audit_date, audit_time, outlet, crew_id, crew, position, shift,
    sop_code, auditor, main_finding, main_root_cause, main_root_cause_detail,
    main_diagnosis_type, main_action, main_pic, main_due_date, main_follow_up,
    priority, record_origin
  ) values (
    v_session_id,
    (p_session->>'audit_date')::date,
    nullif(p_session->>'audit_time', '')::time,
    p_session->>'outlet',
    nullif(p_session->>'crew_id', ''),
    p_session->>'crew',
    nullif(p_session->>'position', ''),
    nullif(p_session->>'shift', ''),
    p_session->>'sop_code',
    nullif(p_session->>'auditor', ''),
    nullif(p_session->>'main_finding', ''),
    nullif(p_session->>'main_root_cause', ''),
    nullif(p_session->>'main_root_cause_detail', ''),
    nullif(p_session->>'main_diagnosis_type', ''),
    nullif(p_session->>'main_action', ''),
    nullif(p_session->>'main_pic', ''),
    nullif(p_session->>'main_due_date', '')::date,
    nullif(p_session->>'main_follow_up', ''),
    nullif(p_session->>'priority', ''),
    coalesce(nullif(p_session->>'record_origin', ''), 'APP')
  )
  returning * into v_session;

  insert into public.audits (
    audit_group_id, crew_id, audit_date, audit_time, outlet, crew, position, shift,
    sop_code, indicator, score, status, diagnosis, risk_level, needs_coaching,
    recommendation, finding, action, pic_action, due_date, follow_up, auditor,
    root_cause, root_cause_detail, diagnosis_type, recurring_issue, early_warning,
    priority, scope, review_status, evidence_url, evidence_urls
  )
  select
    v_session_id,
    nullif(x.crew_id, ''),
    x.audit_date,
    x.audit_time,
    x.outlet,
    x.crew,
    x.position,
    x.shift,
    x.sop_code,
    x.indicator,
    x.score,
    x.status,
    x.diagnosis,
    x.risk_level,
    coalesce(x.needs_coaching, false),
    x.recommendation,
    nullif(x.finding, ''),
    nullif(x.action, ''),
    nullif(x.pic_action, ''),
    x.due_date,
    nullif(x.follow_up, ''),
    x.auditor,
    nullif(x.root_cause, ''),
    nullif(x.root_cause_detail, ''),
    nullif(x.diagnosis_type, ''),
    coalesce(x.recurring_issue, false),
    x.early_warning,
    x.priority,
    x.scope,
    x.review_status,
    x.evidence_url,
    coalesce(x.evidence_urls, '[]'::jsonb)
  from jsonb_to_recordset(p_indicators) as x(
    crew_id text,
    audit_date date,
    audit_time time,
    outlet text,
    crew text,
    position text,
    shift text,
    sop_code text,
    indicator text,
    score numeric,
    status text,
    diagnosis text,
    risk_level text,
    needs_coaching boolean,
    recommendation text,
    finding text,
    action text,
    pic_action text,
    due_date date,
    follow_up text,
    auditor text,
    root_cause text,
    root_cause_detail text,
    diagnosis_type text,
    recurring_issue boolean,
    early_warning text,
    priority text,
    scope text,
    review_status text,
    evidence_url text,
    evidence_urls jsonb
  );

  get diagnostics v_inserted_count = row_count;

  if v_inserted_count <> v_indicator_count then
    raise exception 'Expected % indicator rows, inserted %', v_indicator_count, v_inserted_count;
  end if;

  select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at, a.id), '[]'::jsonb)
    into v_audits
  from public.audits a
  where a.audit_group_id = v_session_id;

  return jsonb_build_object(
    'session', to_jsonb(v_session),
    'indicators', v_audits,
    'indicator_count', v_inserted_count
  );
end;
$$;

revoke all on function public.create_audit_session_with_indicators(jsonb, jsonb) from public;
grant execute on function public.create_audit_session_with_indicators(jsonb, jsonb) to authenticated;

commit;

-- Verification after applying:
-- select routine_name, security_type
-- from information_schema.routines
-- where routine_schema='public'
--   and routine_name='create_audit_session_with_indicators';
