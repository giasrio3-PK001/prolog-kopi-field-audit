-- Prolog Kopi Field Audit — Account Role Management
-- One account has one role. GM/OM/HR may propose; only GM may approve.
begin;

alter table public.user_roles
  drop constraint if exists user_roles_user_id_role_key;
alter table public.user_roles
  drop constraint if exists user_roles_one_role_per_user;
alter table public.user_roles
  add constraint user_roles_one_role_per_user unique (user_id);

create table if not exists public.account_role_change_requests (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references auth.users(id) on delete cascade,
  target_email text not null,
  previous_role text,
  requested_role text not null check (requested_role = any (array['gm','om','spv_area','hr','headbar']::text[])),
  requester_id uuid not null references auth.users(id),
  requester_email text not null,
  requester_role text not null check (requester_role = any (array['gm','om','hr']::text[])),
  notes text,
  status text not null default 'pending' check (status = any (array['pending','approved','rejected']::text[])),
  reviewer_id uuid references auth.users(id),
  reviewer_email text,
  reviewer_role text,
  review_notes text,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  constraint account_role_change_requests_notes_length check (notes is null or length(notes) <= 1000),
  constraint account_role_change_requests_review_notes_length check (review_notes is null or length(review_notes) <= 1000)
);

create index if not exists idx_account_role_requests_status_created
  on public.account_role_change_requests(status, created_at desc);
create index if not exists idx_account_role_requests_target_created
  on public.account_role_change_requests(target_user_id, created_at desc);
create unique index if not exists uq_account_role_requests_one_pending_per_target
  on public.account_role_change_requests(target_user_id) where status='pending';

alter table public.account_role_change_requests enable row level security;
drop policy if exists account_role_requests_select_management on public.account_role_change_requests;
create policy account_role_requests_select_management
  on public.account_role_change_requests for select to authenticated
  using (public.current_user_has_any_role(array['gm','om','hr']));

revoke all on public.account_role_change_requests from anon, public;
grant select on public.account_role_change_requests to authenticated;

create or replace function public.list_account_role_management()
returns table (
  user_id uuid, email text, account_role text,
  created_at timestamptz, last_sign_in_at timestamptz, account_status text
)
language plpgsql security definer set search_path to '' stable
as $function$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if not public.current_user_has_any_role(array['gm','om','hr']) then
    raise exception 'Only GM, OM, or HR may view account role management' using errcode='42501';
  end if;
  return query
  select u.id, coalesce(u.email,'')::text, ur.role, u.created_at, u.last_sign_in_at,
    case when u.deleted_at is not null then 'DELETED'
         when u.banned_until is not null and u.banned_until > now() then 'SUSPENDED'
         else 'ACTIVE' end::text
  from auth.users u
  left join public.user_roles ur on ur.user_id=u.id
  where u.deleted_at is null and coalesce(u.is_anonymous,false)=false
  order by lower(coalesce(u.email,''));
end;
$function$;

create or replace function public.submit_account_role_change_request(
  p_target_user_id uuid, p_requested_role text, p_notes text
) returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  v_requester_role text; v_requester_email text; v_target_email text;
  v_previous_role text; v_request_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if not public.current_user_has_any_role(array['gm','om','hr']) then
    raise exception 'Only GM, OM, or HR may propose account roles' using errcode='42501';
  end if;
  if p_target_user_id is null or p_target_user_id=auth.uid() then
    raise exception 'Choose another account; self-role changes are not allowed';
  end if;
  if p_requested_role is null or p_requested_role not in ('gm','om','spv_area','hr','headbar') then
    raise exception 'Invalid requested role';
  end if;
  if nullif(trim(p_notes),'') is null then raise exception 'Reason for the role assignment is required'; end if;
  if length(trim(p_notes))>1000 then raise exception 'Reason is too long'; end if;

  select ur.role into v_requester_role from public.user_roles ur where ur.user_id=auth.uid() limit 1;
  if v_requester_role not in ('gm','om','hr') then raise exception 'Requester role is not permitted'; end if;
  select u.email into v_requester_email from auth.users u where u.id=auth.uid() and u.deleted_at is null;
  select u.email into v_target_email from auth.users u
    where u.id=p_target_user_id and u.deleted_at is null and coalesce(u.is_anonymous,false)=false;
  if not found then raise exception 'Target account not found or is deleted'; end if;

  select ur.role into v_previous_role from public.user_roles ur where ur.user_id=p_target_user_id limit 1;
  if v_previous_role is not distinct from p_requested_role then
    raise exception 'Account already has the requested role';
  end if;

  insert into public.account_role_change_requests(
    target_user_id,target_email,previous_role,requested_role,
    requester_id,requester_email,requester_role,notes
  ) values(
    p_target_user_id,v_target_email,v_previous_role,p_requested_role,
    auth.uid(),coalesce(v_requester_email,auth.jwt()->>'email',''),v_requester_role,trim(p_notes)
  ) returning id into v_request_id;

  return jsonb_build_object('success',true,'request_id',v_request_id,'status','pending',
    'message','Role request submitted for GM approval');
exception when unique_violation then
  raise exception 'This account already has a pending role-change request';
end;
$function$;

create or replace function public.review_account_role_change_request(
  p_request_id uuid, p_approved boolean, p_review_notes text
) returns jsonb
language plpgsql security definer set search_path to ''
as $function$
declare
  r public.account_role_change_requests%rowtype;
  v_actual_role text; v_reviewer_email text; v_gm_count integer; v_next_status text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='28000'; end if;
  if not public.current_user_has_any_role(array['gm']) then
    raise exception 'Only GM may approve or reject account role changes' using errcode='42501';
  end if;
  if p_approved is null then raise exception 'Approval decision is required'; end if;
  if not p_approved and nullif(trim(p_review_notes),'') is null then
    raise exception 'A reason is required when rejecting a role request';
  end if;
  if p_review_notes is not null and length(trim(p_review_notes))>1000 then
    raise exception 'Review note is too long';
  end if;

  select * into r from public.account_role_change_requests
  where id=p_request_id and status='pending' for update;
  if not found then raise exception 'Pending account role request not found'; end if;

  select ur.role into v_actual_role from public.user_roles ur where ur.user_id=r.target_user_id limit 1;
  if v_actual_role is distinct from r.previous_role then
    raise exception 'Target account role changed after this request was submitted; refresh and submit a new request';
  end if;
  v_reviewer_email:=auth.jwt()->>'email';

  if p_approved then
    if v_actual_role='gm' and r.requested_role<>'gm' then
      select count(*) into v_gm_count from public.user_roles where role='gm';
      if v_gm_count<=1 then raise exception 'The last GM account cannot be changed to another role'; end if;
    end if;
    delete from public.user_roles where user_id=r.target_user_id;
    insert into public.user_roles(user_id,role) values(r.target_user_id,r.requested_role);
    v_next_status:='approved';
  else
    v_next_status:='rejected';
  end if;

  update public.account_role_change_requests
  set status=v_next_status, reviewer_id=auth.uid(),
      reviewer_email=coalesce(v_reviewer_email,''), reviewer_role='gm',
      review_notes=nullif(trim(p_review_notes),''), reviewed_at=now()
  where id=p_request_id;

  return jsonb_build_object('success',true,'status',v_next_status,
    'target_user_id',r.target_user_id,'requested_role',r.requested_role,'role_applied',p_approved);
end;
$function$;

revoke all on function public.list_account_role_management() from public, anon;
revoke all on function public.submit_account_role_change_request(uuid,text,text) from public, anon;
revoke all on function public.review_account_role_change_request(uuid,boolean,text) from public, anon;
grant execute on function public.list_account_role_management() to authenticated;
grant execute on function public.submit_account_role_change_request(uuid,text,text) to authenticated;
grant execute on function public.review_account_role_change_request(uuid,boolean,text) to authenticated;

do $publication$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='account_role_change_requests') then
    alter publication supabase_realtime add table public.account_role_change_requests;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='user_roles') then
    alter publication supabase_realtime add table public.user_roles;
  end if;
end
$publication$;

commit;
