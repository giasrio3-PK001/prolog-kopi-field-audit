-- KPI 90-day accumulated-indicator rule update
-- Target: Supabase Development first. Do not apply to Production until Dev validation passes.
-- This is a manual SQL patch for review and SQL Editor execution, not an automatically applied deployment.
-- Existing view output columns, security_invoker setting and permissions are preserved.
begin;

-- Remove the database-level minimum of five sessions. Session count is informational only.
alter table public.crew_evaluation_cases
  drop constraint if exists crew_evaluation_cases_audit_session_count_check;

-- Average every valid indicator-rating row in the 90-day window.
create or replace view public.crew_kpi_90d
with (security_invoker = true) as
with scoped as (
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
  where a.audit_date between current_date - 90 and current_date
    and a.crew_id is not null
    and a.score between 1 and 5
),
agg as (
  select
    scoped.crew_id,
    avg(scoped.score)::numeric(5,2) as avg_score_90d,
    count(distinct scoped.session_key)::integer as audit_session_count_90d,
    count(*)::integer as total_indicator_ratings_90d,
    max(scoped.audit_date) as last_audit_date_90d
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
    when a.avg_score_90d < 2.50 then 'REVIEW_DOWNWARD'
    when a.avg_score_90d > 3.70 then 'PROMOTION_CANDIDATE'
    else 'MONITOR'
  end as recommendation
from public.crews c
left join agg a on a.crew_id = c.crew_id;

comment on column public.crew_kpi_90d.audit_session_count_90d is
  'Informational only; does not qualify or block a KPI recommendation.';
comment on column public.crew_kpi_90d.total_indicator_ratings_90d is
  'Count of valid indicator-rating rows included in the 90-day KPI average.';
comment on column public.crew_evaluation_cases.audit_session_count is
  'Informational only; no minimum audit-session count is required.';

-- Keep existing authorization and case lifecycle; remove only the five-session condition.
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

  for r in
    select *
    from public.crew_kpi_90d
    where recommendation in ('PROMOTION_CANDIDATE','REVIEW_DOWNWARD')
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
        last_audit_date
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
        r.last_audit_date_90d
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
        updated_at = now()
      where id = v_existing;
    end if;
  end loop;

  return v_count;
end;
$function$;

commit;
