-- Staging table for the one-off APP_ENCRYPTION_KEY rotation
-- (src/lib/key-rotation.ts). Holds the new key for the minutes between
-- staging and the next fast-lane tick, which re-encrypts every mailbox
-- credential and deletes the row.
--
-- Service-role only by design: RLS is enabled with no policies, and the
-- only grant is to service_role. anon/authenticated can neither read nor
-- write it through the Data API.
create table if not exists public.key_rotation (
  id integer primary key check (id = 1),
  new_key text not null,
  created_at timestamptz not null default now()
);

alter table public.key_rotation enable row level security;

grant select, insert, update, delete on public.key_rotation to service_role;
