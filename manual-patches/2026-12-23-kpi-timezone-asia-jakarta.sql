-- KPI date boundaries use Asia/Jakarta regardless of the database session timezone.
-- KPI eligibility: 90 calendar days of observation + 30 distinct active audit dates.
-- All valid indicator-rating rows in the rolling 90-day window contribute to the KPI average.
-- Apply to Development first. Production requires a separately approved migration.
begin;

alter table public.crew_evaluation_cases
  add column if not exists active_days_count integer not null default 0,
  add column if not exists observation_started_on date,
  add column if not exists system_resolution_note text;

create or replace view public.crew_kpi_90d
with (security_invoker = true) as
with valid_history as (
  select
    a.crew_id,
    a.audit_date,
    a.score,
    coalesce(
      a.audit_group_id::text,
      concat_ws(
        '|',
        a.crew_id,
        a.audit_date::text,
        a.outlet,
        coalesce(a.auditor, '')
      )
    ) as session_key
  from public.audits a
  where a.crew_id is not null
    and a.audit_date <= (now() at time zone 'Asia/Jakarta')::date
    and a.score between 1 and 5
),
observation as (
  select
    crew_id,
    min(audit_date)::date as first_valid_audit_date
  from valid_history
  group by crew_id
),
scoped as (
  select *
  from valid_history
  where audit_date between (now() at time zone 'Asia/Jakarta')::date - 89 and (now() at time zone 'Asia/Jakarta')::date
),
agg as (
  select
    scoped.crew_id,
    avg(scoped.score)::numeric(5,2) as avg_score_90d,
    count(distinct scoped.session_key)::integer as audit_session_count_90d,
    count(*)::integer as total_indicator_ratings_90d,
    count(distinct scoped.audit_date)::integer as active_days_90d,
    max(scoped.audit_date)::date as last_audit_date_90d
  from scoped
  group by scoped.crew_id
)
select
  c.crew_id,
  c.name as crew_name,
  (
    select ca.outlet
    from public.crew_assignments ca
    where ca.crew_id = c.crew_id
      and ca.status = 'ACTIVE'
      and ca.end_date is null
    order by ca.start_date desc
    limit 1
  ) as current_outlet,
  c."position" as master_position,
  a.avg_score_90d,
  coalesce(a.audit_session_count_90d, 0) as audit_session_count_90d,
  coalesce(a.total_indicator_ratings_90d, 0) as total_indicator_ratings_90d,
  a.last_audit_date_90d,
  case
    when coalesce(a.total_indicator_ratings_90d, 0) = 0 then 'NO_DATA'
    when o.first_valid_audit_date is null
      or o.first_valid_audit_date > (now() at time zone 'Asia/Jakarta')::date - 89
      or coalesce(a.active_days_90d, 0) < 30
      then 'INSUFFICIENT_DATA'
    when a.avg_score_90d < 2.50 then 'REVIEW_DOWNWARD'
    when a.avg_score_90d > 3.70 then 'PROMOTION_CANDIDATE'
    else 'MONITOR'
  end as recommendation,
  coalesce(a.active_days_90d, 0) as active_days_90d,
  o.first_valid_audit_date,
  case
    when o.first_valid_audit_date is null then 0
    else greatest((now() at time zone 'Asia/Jakarta')::date - o.first_valid_audit_date + 1, 0)
  end::integer as observation_days,
  (
    coalesce(a.total_indicator_ratings_90d, 0) > 0
    and o.first_valid_audit_date <= (now() at time zone 'Asia/Jakarta')::date - 89
    and coalesce(a.active_days_90d, 0) >= 30
  ) as eligible_for_evaluation
from public.crews c
left join agg a on a.crew_id = c.crew_id
left join observation o on o.crew_id = c.crew_id;

comment on column public.crew_kpi_90d.audit_session_count_90d is
  'Informational only. Multiple valid audit sessions on one date do not increase active-day eligibility.';
comment on column public.crew_kpi_90d.active_days_90d is
  'Count of distinct calendar dates with at least one valid indicator rating in the rolling 90-day window.';
comment on column public.crew_kpi_90d.observation_days is
  'Calendar days since the crew first received a valid scored audit, inclusive of that first date.';
comment on column public.crew_kpi_90d.eligible_for_evaluation is
  'True only after 90 calendar days of observed valid audit history and at least 30 distinct active dates in the rolling 90-day window.';
comment on column public.crew_evaluation_cases.active_days_count is
  'Number of distinct active audit dates in the 90-day KPI window at case creation or last sync.';
comment on column public.crew_evaluation_cases.observation_started_on is
  'First valid scored audit date used to establish the 90-day observation period.';
comment on column public.crew_evaluation_cases.system_resolution_note is
  'Explanation for a system-driven case cancellation; retained for audit history.';

update public.crew_evaluation_cases c
set
  active_days_count = coalesce(k.active_days_90d, 0),
  observation_started_on = k.first_valid_audit_date
from public.crew_kpi_90d k
where k.crew_id = c.crew_id;

create or replace function public.sync_crew_evaluation_cases()
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_count integer := 0;
  r record;
  v_type text;
  v_existing uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if not public.current_user_has_any_role(array['gm','om','hr','spv_area','spv_kitchen']) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  -- Retain history, but close stale system-generated cases that have not entered investigation.
  update public.crew_evaluation_cases c
  set
    status = 'CANCELLED',
    active_days_count = coalesce(k.active_days_90d, 0),
    observation_started_on = k.first_valid_audit_date,
    system_resolution_note = 'Dibatalkan otomatis karena belum memenuhi syarat evaluasi KPI: pengamatan valid minimal 90 hari kalender dan audit valid pada minimal 30 tanggal berbeda dalam rolling 90 hari.',
    updated_at = now()
  from public.crew_kpi_90d k
  where c.crew_id = k.crew_id
    and c.created_by_system = true
    and c.status = 'PENDING_INVESTIGATION'
    and k.recommendation not in ('PROMOTION_CANDIDATE','REVIEW_DOWNWARD')
    and not exists (
      select 1
      from public.crew_evaluation_investigations i
      where i.case_id = c.id
    )
    and not exists (
      select 1
      from public.crew_evaluation_reviews rv
      where rv.case_id = c.id
    );

  for r in
    select *
    from public.crew_kpi_90d
    where recommendation in ('PROMOTION_CANDIDATE','REVIEW_DOWNWARD')
      and eligible_for_evaluation = true
  loop
    v_type := case
      when r.recommendation = 'PROMOTION_CANDIDATE' then 'promotion'
      else 'demotion'
    end;

    select id
    into v_existing
    from public.crew_evaluation_cases
    where crew_id = r.crew_id
      and status in (
        'PENDING_INVESTIGATION',
        'INVESTIGATION_PROCESS',
        'INVESTIGATION_SUBMITTED',
        'MANAGEMENT_REVIEW',
        'NEED_REVISION'
      )
    limit 1;

    if v_existing is null
       and not exists (
         select 1
         from public.crew_evaluation_cases
         where crew_id = r.crew_id
           and case_type = v_type
           and status <> 'CANCELLED'
           and detected_at >= now() - interval '90 days'
       ) then
      insert into public.crew_evaluation_cases(
        crew_id,
        crew_name,
        outlet,
        current_position,
        case_type,
        avg_score,
        audit_session_count,
        indicator_count,
        last_audit_date,
        active_days_count,
        observation_started_on
      )
      values (
        r.crew_id,
        r.crew_name,
        r.current_outlet,
        r.master_position,
        v_type,
        r.avg_score_90d,
        r.audit_session_count_90d,
        r.total_indicator_ratings_90d,
        r.last_audit_date_90d,
        r.active_days_90d,
        r.first_valid_audit_date
      );
      v_count := v_count + 1;
    elsif v_existing is not null then
      update public.crew_evaluation_cases
      set
        crew_name = r.crew_name,
        outlet = r.current_outlet,
        current_position = r.master_position,
        avg_score = r.avg_score_90d,
        audit_session_count = r.audit_session_count_90d,
        indicator_count = r.total_indicator_ratings_90d,
        last_audit_date = r.last_audit_date_90d,
        active_days_count = r.active_days_90d,
        observation_started_on = r.first_valid_audit_date,
        updated_at = now()
      where id = v_existing;
    end if;
  end loop;

  return v_count;
end;
$function$;

commit;