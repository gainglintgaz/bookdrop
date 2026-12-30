begin;

-- The foreign key arbitrates concurrent uploads and checklist deletions.
-- Keep the separate cascades from clients and bookkeepers for account deletion.
alter table public.document_uploads
  drop constraint document_uploads_requirement_id_fkey,
  add constraint document_uploads_requirement_id_fkey
    foreign key (requirement_id) references public.document_requirements(id) on delete no action;

-- This endpoint only exists once the protective foreign key is in place.
-- SECURITY INVOKER keeps the caller's existing owner policy in effect.
create function public.remove_unused_document_requirements(
  p_client_id uuid,
  p_requirement_ids uuid[]
) returns void
language sql
security invoker
set search_path = ''
as $$
  delete from public.document_requirements
   where client_id = p_client_id
     and id = any(p_requirement_ids);
$$;

revoke all on function public.remove_unused_document_requirements(uuid, uuid[]) from public, anon;
grant execute on function public.remove_unused_document_requirements(uuid, uuid[]) to authenticated;

-- A claim is committed before calling Resend and survives an audit insert failure.
-- Keep it after provider acceptance or an unknown outcome. A known rejection
-- can release it so the next scheduled run can try again.
create table public.auto_reminder_claims (
  idempotency_key text primary key,
  client_id uuid not null references public.clients(id) on delete cascade,
  claimed_at timestamptz not null default now()
);

create index auto_reminder_claims_client_id_idx on public.auto_reminder_claims(client_id);

alter table public.auto_reminder_claims enable row level security;
revoke all on table public.auto_reminder_claims from public, anon, authenticated;
grant select, insert, delete on table public.auto_reminder_claims to service_role;

commit;
