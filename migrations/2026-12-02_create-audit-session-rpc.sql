-- PROLOG KOPI FIELD AUDIT
-- Atomic + retry-safe RPC: create one parent session and all indicator rows.
-- Apply only AFTER 2026-12-02_create-audit-sessions.sql.
-- SECURITY INVOKER keeps the caller's table privileges and RLS policies active.
-- Does not create coaching_actions.
-- Stores a canonical request fingerprint so a reused UUID cannot silently accept different data.

begin;

alter table public.audit_sessions
  add column if not exists request_fingerprint text;

create or replace function public.create_audit_session_with_indicators(
  p_session jsonb,
  p_indicators jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session_id uuid;
  v_session public.audit_sessions%rowtype;
  v_indicator_count integer;
  v_inserted_count integer;
  v_existing_count integer;
  v_request_fingerprint text;
  v_priority text;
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

  if nullif(trim(p_session->>'audit_date'), '') is null
     or nullif(trim(p_session->>'outlet'), '') is null
     or nullif(trim(p_session->>'crew'), '') is null
     or nullif(trim(p_session->>'crew_id'), '') is null
     or nullif(trim(p_session->>'sop_code'), '') is null then
    raise exception 'Session requires audit_date, outlet, crew and sop_code';
  end if;

  v_session_id := coalesce(nullif(p_session->>'id', '')::uuid, gen_random_uuid());

  -- Serialize retries using the same client-generated session UUID. This avoids
  -- concurrent duplicate-parent inserts when an offline retry races another request.
  perform pg_advisory_xact_lock(hashtextextended(v_session_id::text, 0));

  -- jsonb canonicalizes object-key order; array order remains significant.
  v_request_fingerprint := md5(jsonb_build_object(
    'session', p_session || jsonb_build_object('id', v_session_id),
    'indicators', p_indicators
  )::text);

  -- Validate each child row against the parent identity before inserting anything.
  if exists (
    select 1
    from jsonb_to_recordset(p_indicators) as x(
      audit_date text, audit_time text, outlet text, crew_id text,
      crew text, position text, shift text, sop_code text, auditor text,
      indicator text, score text, evidence_urls jsonb, evidence_url text
    )
    where nullif(trim(x.indicator), '') is null
       or nullif(trim(x.score), '') is null
       or (x.score)::numeric < 1
       or (x.score)::numeric > 5
       or x.audit_date is distinct from p_session->>'audit_date'
       or nullif(x.audit_time, '') is distinct from nullif(p_session->>'audit_time', '')
       or x.outlet is distinct from p_session->>'outlet'
       or nullif(x.crew_id, '') is distinct from nullif(p_session->>'crew_id', '')
       or x.crew is distinct from p_session->>'crew'
       or nullif(x.position, '') is distinct from nullif(p_session->>'position', '')
       or nullif(x.shift, '') is distinct from nullif(p_session->>'shift', '')
       or x.sop_code is distinct from p_session->>'sop_code'
       or nullif(x.auditor, '') is distinct from nullif(p_session->>'auditor', '')
       or (x.evidence_urls is not null and jsonb_typeof(x.evidence_urls) <> 'array')
       or jsonb_array_length(
            case when jsonb_typeof(x.evidence_urls) = 'array' then x.evidence_urls else '[]'::jsonb end
          ) > 10
       or coalesce(nullif(x.evidence_url, ''), '') is distinct from coalesce(x.evidence_urls->>0, '')
       or exists (
            select 1
            from jsonb_array_elements_text(
              case when jsonb_typeof(x.evidence_urls) = 'array' then x.evidence_urls else '[]'::jsonb end
            ) ev(value)
            where ev.value !~ (
              '^evidence/' || auth.uid()::text || '/[0-9]+-[0-9a-fA-F-]{36}[.]jpg
  select * into v_session
  from public.audit_sessions
  where id = v_session_id;

  if found then
    if v_session.request_fingerprint is null
       or v_session.request_fingerprint <> v_request_fingerprint then
      raise exception 'Session UUID already exists with a different or unverifiable payload';
    end if;

    select count(*) into v_existing_count
    from public.audits
    where audit_group_id = v_session_id;

    if v_existing_count <> v_indicator_count then
      raise exception 'Session UUID already exists with a different indicator count';
    end if;

    select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at, a.id), '[]'::jsonb)
      into v_audits
    from public.audits a
    where a.audit_group_id = v_session_id;

    return jsonb_build_object(
      'session', to_jsonb(v_session),
      'indicators', v_audits,
      'indicator_count', v_existing_count,
      'already_saved', true
    );
  end if;

  insert into public.audit_sessions (
    id, audit_date, audit_time, outlet, crew_id, crew, position, shift,
    sop_code, auditor, main_finding, main_root_cause, main_root_cause_detail,
    main_diagnosis_type, main_action, main_pic, main_due_date, main_follow_up,
    priority, record_origin, request_fingerprint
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
    coalesce(nullif(p_session->>'record_origin', ''), 'APP'),
    v_request_fingerprint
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
    x.audit_date::date,
    nullif(x.audit_time, '')::time,
    x.outlet, x.crew, nullif(x.position, ''), nullif(x.shift, ''),
    x.sop_code, x.indicator, x.score::numeric, x.status, x.diagnosis,
    x.risk_level, coalesce(nullif(x.needs_coaching, '')::boolean, false),
    x.recommendation, nullif(x.finding, ''), nullif(x.action, ''),
    nullif(x.pic_action, ''), nullif(x.due_date, '')::date,
    nullif(x.follow_up, ''), nullif(x.auditor, ''), nullif(x.root_cause, ''),
    nullif(x.root_cause_detail, ''), nullif(x.diagnosis_type, ''),
    coalesce(nullif(x.recurring_issue, '')::boolean, false), x.early_warning,
    x.priority, x.scope, x.review_status, nullif(x.evidence_url, ''),
    coalesce(x.evidence_urls, '[]'::jsonb)
  from jsonb_to_recordset(p_indicators) as x(
    crew_id text, audit_date text, audit_time text, outlet text, crew text,
    position text, shift text, sop_code text, indicator text, score text,
    status text, diagnosis text, risk_level text, needs_coaching text,
    recommendation text, finding text, action text, pic_action text,
    due_date text, follow_up text, auditor text, root_cause text,
    root_cause_detail text, diagnosis_type text, recurring_issue text,
    early_warning text, priority text, scope text, review_status text,
    evidence_url text, evidence_urls jsonb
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
    'indicator_count', v_inserted_count,
    'already_saved', false
  );
end;
$$;

revoke all on function public.create_audit_session_with_indicators(jsonb, jsonb) from public;
grant execute on function public.create_audit_session_with_indicators(jsonb, jsonb) to authenticated;

commit;

-- Verify after applying:
-- select routine_name, security_type
-- from information_schema.routines
-- where routine_schema='public'
--   and routine_name='create_audit_session_with_indicators';

            )
          )
  ) then
    raise exception 'Indicator identity, score or evidence does not match the parent session';
  end if;

  if coalesce(nullif(p_session->>'record_origin', ''), 'APP') <> 'APP' then
    raise exception 'New audit sessions must use record_origin APP';
  end if;

  -- Derive priority from rated indicators on the server; unscored indicators
  -- are omitted from p_indicators and cannot accidentally raise priority.
  select case
    when bool_or(x.score::numeric <= 2) then 'HIGH'
    when bool_or(x.score::numeric = 3) then 'MEDIUM'
    else 'LOW'
  end
  into v_priority
  from jsonb_to_recordset(p_indicators) as x(score text);

  -- A session can contain each configured SOP indicator only once.
  if exists (
    select x.indicator
    from jsonb_to_recordset(p_indicators) as x(indicator text)
    group by x.indicator
    having count(*) > 1
  ) then
    raise exception 'Duplicate indicators are not allowed in one audit session';
  end if;

  -- Do not accept arbitrary indicator labels outside the selected SOP catalog.
  if exists (
    select 1
    from jsonb_to_recordset(p_indicators) as x(indicator text)
    where not exists (
      select 1
      from public.indicators i
      where i.sop_code = p_session->>'sop_code'
        and i.indicator = x.indicator
    )
  ) then
    raise exception 'Every indicator must belong to the selected SOP';
  end if;

  -- Repeated calls with the same session UUID are safe for offline retry.
  select * into v_session
  from public.audit_sessions
  where id = v_session_id;

  if found then
    if v_session.request_fingerprint is null
       or v_session.request_fingerprint <> v_request_fingerprint then
      raise exception 'Session UUID already exists with a different or unverifiable payload';
    end if;

    select count(*) into v_existing_count
    from public.audits
    where audit_group_id = v_session_id;

    if v_existing_count <> v_indicator_count then
      raise exception 'Session UUID already exists with a different indicator count';
    end if;

    select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at, a.id), '[]'::jsonb)
      into v_audits
    from public.audits a
    where a.audit_group_id = v_session_id;

    return jsonb_build_object(
      'session', to_jsonb(v_session),
      'indicators', v_audits,
      'indicator_count', v_existing_count,
      'already_saved', true
    );
  end if;

  insert into public.audit_sessions (
    id, audit_date, audit_time, outlet, crew_id, crew, position, shift,
    sop_code, auditor, main_finding, main_root_cause, main_root_cause_detail,
    main_diagnosis_type, main_action, main_pic, main_due_date, main_follow_up,
    priority, record_origin, request_fingerprint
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
    v_priority,
    'APP',
    v_request_fingerprint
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
    x.audit_date::date,
    nullif(x.audit_time, '')::time,
    x.outlet, x.crew, nullif(x.position, ''), nullif(x.shift, ''),
    x.sop_code, x.indicator, x.score::numeric, x.status, x.diagnosis,
    x.risk_level, coalesce(nullif(x.needs_coaching, '')::boolean, false),
    x.recommendation, nullif(x.finding, ''), nullif(x.action, ''),
    nullif(x.pic_action, ''), nullif(x.due_date, '')::date,
    nullif(x.follow_up, ''), nullif(x.auditor, ''), nullif(x.root_cause, ''),
    nullif(x.root_cause_detail, ''), nullif(x.diagnosis_type, ''),
    coalesce(nullif(x.recurring_issue, '')::boolean, false), x.early_warning,
    x.priority, x.scope, x.review_status, nullif(x.evidence_url, ''),
    coalesce(x.evidence_urls, '[]'::jsonb)
  from jsonb_to_recordset(p_indicators) as x(
    crew_id text, audit_date text, audit_time text, outlet text, crew text,
    position text, shift text, sop_code text, indicator text, score text,
    status text, diagnosis text, risk_level text, needs_coaching text,
    recommendation text, finding text, action text, pic_action text,
    due_date text, follow_up text, auditor text, root_cause text,
    root_cause_detail text, diagnosis_type text, recurring_issue text,
    early_warning text, priority text, scope text, review_status text,
    evidence_url text, evidence_urls jsonb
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
    'indicator_count', v_inserted_count,
    'already_saved', false
  );
end;
$$;

revoke all on function public.create_audit_session_with_indicators(jsonb, jsonb) from public;
grant execute on function public.create_audit_session_with_indicators(jsonb, jsonb) to authenticated;

commit;

-- Verify after applying:
-- select routine_name, security_type
-- from information_schema.routines
-- where routine_schema='public'
--   and routine_name='create_audit_session_with_indicators';
