-- 0029 — Inbox threads without the 500-thread ceiling (owner decision 2026-12-16).
--
-- The inbox page used to scan inbound messages with `.limit(5000)`, keep the
-- first 500 conversation ids, and list at most 500 threads — so with 1,206
-- replied threads in the database, more than half the inbox was unreachable
-- and the unread badge was counted over that same sliced set. PostgREST
-- clips any single request to 1,000 rows regardless, so raising the limits
-- in code alone could not fix it either.
--
-- These two functions do the work in the database instead: "replied thread"
-- is an EXISTS over messages, the filter and the paging happen server-side,
-- and the counts are exact over every replied thread. The page asks for one
-- page of threads at a time, so the inbox stays reachable to 2,000,000
-- threads without ever shipping them all to the browser.
--
-- Both functions are SECURITY INVOKER: row-level security still decides what
-- the caller may see, exactly as the table queries they replace did.

create index if not exists messages_conversation_direction_idx
  on public.messages (conversation_id, direction);

create index if not exists conversations_workspace_status_idx
  on public.conversations (workspace_id, status, last_message_at desc);

create or replace function public.inbox_threads(
  p_workspace_id uuid,
  p_filter text default 'open',
  p_limit integer default 50,
  p_offset integer default 0
)
returns table (
  id uuid,
  contact_id uuid,
  mailbox_id uuid,
  subject text,
  last_message_at timestamptz,
  last_direction text,
  is_read boolean,
  status text,
  contact_email text,
  contact_domain text,
  contact_first_name text,
  mailbox_email text,
  total_count bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    c.id,
    c.contact_id,
    c.mailbox_id,
    c.subject,
    c.last_message_at,
    c.last_direction,
    c.is_read,
    c.status,
    ct.email,
    ct.domain,
    ct.first_name,
    mb.email,
    count(*) over () as total_count
  from public.conversations c
  join public.contacts ct on ct.id = c.contact_id
  left join public.mailboxes mb on mb.id = c.mailbox_id
  where c.workspace_id = p_workspace_id
    and exists (
      select 1
      from public.messages m
      where m.conversation_id = c.id
        and m.direction = 'inbound'
    )
    and (
      p_filter = 'all'
      or (p_filter = 'unread' and c.is_read = false)
      or (p_filter not in ('all', 'unread') and c.status = 'open')
    )
  order by c.last_message_at desc, c.id desc
  limit greatest(1, least(coalesce(p_limit, 50), 500))
  offset greatest(0, least(coalesce(p_offset, 0), 2000000));
$$;

create or replace function public.inbox_counts(p_workspace_id uuid)
returns table (
  replied_total bigint,
  open_total bigint,
  unread_total bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    count(*),
    count(*) filter (where c.status = 'open'),
    count(*) filter (where c.is_read = false)
  from public.conversations c
  where c.workspace_id = p_workspace_id
    and exists (
      select 1
      from public.messages m
      where m.conversation_id = c.id
        and m.direction = 'inbound'
    );
$$;

-- PostgREST exposes functions to anon/authenticated through PUBLIC execute;
-- the inbox is a signed-in surface, so anon gets nothing. RLS (invoker
-- rights) remains the real access check for authenticated callers.
revoke execute on function public.inbox_threads(uuid, text, integer, integer) from public, anon;
revoke execute on function public.inbox_counts(uuid) from public, anon;
grant execute on function public.inbox_threads(uuid, text, integer, integer) to authenticated, service_role;
grant execute on function public.inbox_counts(uuid) to authenticated, service_role;
