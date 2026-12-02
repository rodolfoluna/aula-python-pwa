begin;

create table public.aula_sessions (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references public.aula_profiles(id) on delete cascade,
  email text not null,
  remembered boolean not null default false,
  expires_at timestamptz not null
);
create index aula_sessions_user_idx on public.aula_sessions(user_id);
create index aula_sessions_expiration_idx on public.aula_sessions(expires_at);

alter table public.aula_sessions enable row level security;
revoke all on public.aula_sessions from public, anon, authenticated;
grant select, insert, delete on public.aula_sessions to service_role;

-- Also invalidate the site's cookies if a password is changed outside the app.
create function public.aula_revoke_sessions_on_password_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.aula_sessions where user_id = new.id;
  return new;
end;
$$;
revoke all on function public.aula_revoke_sessions_on_password_change() from public, anon, authenticated;
create trigger aula_password_revokes_sessions
after update of encrypted_password on auth.users
for each row when (old.encrypted_password is distinct from new.encrypted_password)
execute function public.aula_revoke_sessions_on_password_change();

commit;
