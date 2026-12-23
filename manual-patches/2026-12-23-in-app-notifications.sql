-- In-app notification inbox for Headbar-submitted audits and eligible KPI review cases.
begin;
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null,
  notification_type text not null check (notification_type in ('AUDIT_SUBMITTED','KPI_REVIEW','HEADBAR_REQUEST_DECISION')),
  title text not null,
  message text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique(user_id,event_key)
);
create index if not exists idx_user_notifications_inbox on public.user_notifications(user_id,created_at desc);
alter table public.user_notifications enable row level security;
drop policy if exists user_notifications_select_own on public.user_notifications;
create policy user_notifications_select_own on public.user_notifications for select to authenticated using (user_id=(select auth.uid()));
drop policy if exists user_notifications_update_own on public.user_notifications;
create policy user_notifications_update_own on public.user_notifications for update to authenticated using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()));
revoke all on public.user_notifications from anon,public;
grant select,update on public.user_notifications to authenticated;

create or replace function public.notify_audit_session_submitted()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid(); v_event_key text := 'audit:'||new.id::text;
begin
 if new.record_origin <> 'APP' then return new; end if;
 if v_actor is null or not exists (
   select 1 from public.user_roles ar where ar.user_id=v_actor
   and lower(replace(replace(trim(ar.role),' ','_'),'-','_'))='headbar'
 ) then return new; end if;
 insert into public.user_notifications(user_id,event_key,notification_type,title,message,payload)
 select distinct ur.user_id,v_event_key,'AUDIT_SUBMITTED','Audit lapangan baru disubmit',
   format('%s mengirim audit %s untuk crew %s di outlet %s.',coalesce(new.auditor,'Headbar / Outlet Leader'),coalesce(new.sop_code,'SOP'),coalesce(new.crew,'—'),coalesce(new.outlet,'—')),
   jsonb_build_object('audit_session_id',new.id,'outlet',new.outlet,'crew',new.crew,'crew_id',new.crew_id,'sop_code',new.sop_code,'audit_date',new.audit_date,'audit_time',new.audit_time,'auditor',new.auditor)
 from public.user_roles ur
 where lower(replace(replace(trim(ur.role),' ','_'),'-','_')) in ('gm','om','hr','spv_area') and ur.user_id<>v_actor
 on conflict(user_id,event_key) do nothing;
 return new;
end $$;
drop trigger if exists trg_notify_audit_session_submitted on public.audit_sessions;
create trigger trg_notify_audit_session_submitted after insert on public.audit_sessions for each row execute function public.notify_audit_session_submitted();
revoke all on function public.notify_audit_session_submitted() from public,anon,authenticated;

create or replace function public.notify_crew_kpi_review_case()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_event_key text := 'kpi-review:'||new.id::text;
begin
 if new.case_type not in ('promotion','demotion') or coalesce(new.created_by_system,false) is not true then return new; end if;
 insert into public.user_notifications(user_id,event_key,notification_type,title,message,payload)
 select distinct ur.user_id,v_event_key,'KPI_REVIEW',
   case when new.case_type='promotion' then 'KPI 90 hari: kandidat promosi perlu review' else 'KPI 90 hari: review penurunan diperlukan' end,
   format('Crew %s (%s) di %s memiliki skor rata-rata %s dan perlu investigasi lapangan.',coalesce(new.crew_name,'—'),coalesce(new.crew_id,'—'),coalesce(new.outlet,'—'),coalesce(new.avg_score::text,'—')),
   jsonb_build_object('case_id',new.id,'crew_id',new.crew_id,'crew_name',new.crew_name,'outlet',new.outlet,'case_type',new.case_type,'avg_score',new.avg_score,'active_days_count',new.active_days_count,'observation_started_on',new.observation_started_on)
 from public.user_roles ur
 where lower(replace(replace(trim(ur.role),' ','_'),'-','_')) in ('gm','om','hr','spv_area')
 on conflict(user_id,event_key) do nothing;
 return new;
end $$;
drop trigger if exists trg_notify_crew_kpi_review_case on public.crew_evaluation_cases;
create trigger trg_notify_crew_kpi_review_case after insert on public.crew_evaluation_cases for each row execute function public.notify_crew_kpi_review_case();
revoke all on function public.notify_crew_kpi_review_case() from public,anon,authenticated;
do $$ begin alter publication supabase_realtime add table public.user_notifications; exception when duplicate_object then null; end $$;
comment on table public.user_notifications is 'Per-user in-app notification inbox. Server-created and idempotent per user/event.';
commit;

-- Headbar receives only approval/rejection results for its own Part Time -> Full Time requests.
create or replace function public.notify_headbar_part_time_full_time_decision()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_event_key text; v_decision text;
begin
 if new.status not in ('approved','rejected') or old.status is not distinct from new.status then return new; end if;
 if lower(replace(replace(trim(coalesce(new.requester_current_role,'')),' ','_'),'-','_')) <> 'headbar' then return new; end if;
 if lower(replace(replace(trim(coalesce(new.current_position,'')),' ','_'),'-','_')) <> 'part_time'
    or lower(replace(replace(trim(coalesce(new.requested_role,'')),' ','_'),'-','_')) <> 'full_time'
    or coalesce(new.request_type,'') <> 'promotion' then return new; end if;
 v_decision:=case when new.status='approved' then 'disetujui' else 'ditolak' end;
 v_event_key:='headbar-pt-ft-decision:'||new.id::text||':'||new.status;
 insert into public.user_notifications(user_id,event_key,notification_type,title,message,payload)
 select distinct oa.user_id,v_event_key,'HEADBAR_REQUEST_DECISION',
  case when new.status='approved' then 'Pengajuan Part Time → Full Time disetujui' else 'Pengajuan Part Time → Full Time ditolak' end,
  format('Pengajuan crew %s di outlet %s %s oleh %s.',coalesce(new.subject_crew_name,'—'),coalesce(new.subject_outlet,'—'),v_decision,coalesce(new.reviewed_by_email,'reviewer')),
  jsonb_build_object('request_id',new.id,'crew_id',new.subject_crew_id,'crew_name',new.subject_crew_name,'outlet',new.subject_outlet,'requested_role',new.requested_role,'status',new.status,'reviewed_at',new.reviewed_at,'review_notes',new.notes)
 from public.outlet_access_assignments oa join public.user_roles ur on ur.user_id=oa.user_id
 where oa.is_active is true and oa.outlet=new.subject_outlet and oa.user_id=new.requested_by
 and lower(replace(replace(trim(ur.role),' ','_'),'-','_'))='headbar'
 on conflict(user_id,event_key) do nothing;
 return new;
end $$;
drop trigger if exists trg_notify_headbar_part_time_full_time_decision on public.role_change_requests;
create trigger trg_notify_headbar_part_time_full_time_decision after update of status on public.role_change_requests for each row execute function public.notify_headbar_part_time_full_time_decision();
revoke all on function public.notify_headbar_part_time_full_time_decision() from public,anon,authenticated;
