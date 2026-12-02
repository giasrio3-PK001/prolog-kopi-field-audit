-- PROLOG KOPI FIELD AUDIT
-- Harden private audit evidence uploads and permit deletion only for the
-- authenticated uploader's own evidence objects that are not linked to any audit.
-- Apply after deploying the matching app.js path format:
-- evidence/<auth.uid()>/<timestamp>-<uuid>.jpg
--
-- This migration does NOT alter either existing Storage SELECT policy.
-- It does NOT grant broad UPDATE or DELETE access.

begin;

-- Limit the bucket to the exact output produced by compressImage()/uploadEvidence().
do $$
declare
  v_updated integer;
begin
  update storage.buckets
  set file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg']::text[]
  where id = 'audit-evidence';

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Expected exactly one audit-evidence bucket; found %', v_updated;
  end if;
end;
$$;

-- SECURITY DEFINER is used only for this reference check so that a former
-- outlet assignee cannot delete a linked file merely because audits RLS hides
-- the audit row from that user. audits FORCE RLS is disabled in the verified DB.
create or replace function public.audit_evidence_object_is_unlinked(p_object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
set row_security = off
as $function$
  select
    p_object_name is not null
    and split_part(p_object_name, '/', 1) = 'evidence'
    and split_part(p_object_name, '/', 2) = auth.uid()::text
    and not exists (
      select 1
      from public.audits a
      where
        a.evidence_url = p_object_name
        or split_part(
          split_part(coalesce(a.evidence_url, ''), '/storage/v1/object/public/audit-evidence/', 2),
          '?', 1
        ) = p_object_name
        or split_part(
          split_part(coalesce(a.evidence_url, ''), '/storage/v1/object/sign/audit-evidence/', 2),
          '?', 1
        ) = p_object_name
        or split_part(
          split_part(coalesce(a.evidence_url, ''), '/storage/v1/object/authenticated/audit-evidence/', 2),
          '?', 1
        ) = p_object_name
        or exists (
          select 1
          from jsonb_array_elements_text(
            case
              when jsonb_typeof(a.evidence_urls) = 'array' then a.evidence_urls
              else '[]'::jsonb
            end
          ) ev(value)
          where
            ev.value = p_object_name
            or split_part(split_part(ev.value, '/storage/v1/object/public/audit-evidence/', 2), '?', 1) = p_object_name
            or split_part(split_part(ev.value, '/storage/v1/object/sign/audit-evidence/', 2), '?', 1) = p_object_name
            or split_part(split_part(ev.value, '/storage/v1/object/authenticated/audit-evidence/', 2), '?', 1) = p_object_name
        )
    );
$function$;

revoke all on function public.audit_evidence_object_is_unlinked(text) from public, anon;
grant execute on function public.audit_evidence_object_is_unlinked(text) to authenticated;

-- Replace the previous bucket-only upload rule. Each user writes only under
-- evidence/<their-auth-user-id>/ and only JPEG objects.
drop policy if exists "Authenticated upload audit evidence" on storage.objects;
create policy "Authenticated upload audit evidence"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'audit-evidence'
  and (storage.foldername(name))[1] = 'evidence'
  and (storage.foldername(name))[2] = auth.uid()::text
  and right(lower(name), 4) = '.jpg'
);

-- A failed pre-commit upload can be cleaned up by its owner. Once a file is
-- referenced by an audit row, this policy denies deletion even if that audit
-- is no longer visible to the uploader under audits RLS.
drop policy if exists audit_evidence_delete_own_unlinked on storage.objects;
create policy audit_evidence_delete_own_unlinked
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'audit-evidence'
  and (storage.foldername(name))[1] = 'evidence'
  and (storage.foldername(name))[2] = auth.uid()::text
  and public.audit_evidence_object_is_unlinked(name)
);

-- Existing private SELECT policies remain unchanged. No UPDATE policy is added.
commit;

-- Post-migration verification:
-- select id, name, public, file_size_limit, allowed_mime_types
-- from storage.buckets where id = 'audit-evidence';
-- select policyname, roles, cmd, qual, with_check
-- from pg_policies where schemaname='storage' and tablename='objects'
-- order by policyname;
