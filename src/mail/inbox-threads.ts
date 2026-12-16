import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Inbox thread loading with no 500-thread ceiling.
 *
 * The page used to scan inbound messages (`.limit(5000)`), keep the first
 * 500 conversation ids, and list at most 500 threads — with 1,206 replied
 * threads in the database, most of the inbox was unreachable and the unread
 * badge was counted over the sliced set. Threads are now resolved in the
 * database (`inbox_threads` / `inbox_counts`, migration 0029) and paged 50
 * at a time, so every replied thread stays reachable — the offset ceiling
 * is 2,000,000 threads — while each page load still ships only one page.
 *
 * If the RPCs are missing (an environment where 0029 has not been applied),
 * the fallback below rebuilds the same answer by paging: inbound messages
 * in 1,000-row pages to collect replied conversation ids, then the
 * conversations themselves in chunks. Slower, but never capped at 500.
 */

export const INBOX_PAGE_SIZE = 50;
export const INBOX_MAX_THREADS = 2_000_000;
export const THREAD_MAX_MESSAGES = 2_000_000;

const PAGE_SIZE = 1_000;
const IN_CHUNK = 200;

export type InboxFilter = "open" | "unread" | "all";

export interface InboxThread {
  id: string;
  contact_id: string;
  mailbox_id: string | null;
  subject: string | null;
  last_message_at: string;
  last_direction: "inbound" | "outbound" | null;
  is_read: boolean;
  status: string;
  contacts: { email: string; domain: string | null; first_name: string | null } | null;
  mailboxes: { email: string } | null;
}

export interface InboxCounts {
  replied: number;
  open: number;
  unread: number;
}

export function parseInboxFilter(raw: string | undefined): InboxFilter {
  return raw === "unread" || raw === "all" ? raw : "open";
}

/** Clamps a requested page into the pages that actually exist. */
export function resolveInboxPage(
  rawPage: string | number | undefined,
  total: number,
  pageSize: number = INBOX_PAGE_SIZE,
): { page: number; totalPages: number; offset: number } {
  const totalPages = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  const requested =
    typeof rawPage === "number"
      ? rawPage
      : Number.parseInt(String(rawPage ?? "1"), 10) || 1;
  const page = Math.min(totalPages, Math.max(1, Math.floor(requested)));
  return { page, totalPages, offset: (page - 1) * pageSize };
}

function totalForFilter(counts: InboxCounts, filter: InboxFilter): number {
  return filter === "unread"
    ? counts.unread
    : filter === "all"
      ? counts.replied
      : counts.open;
}

interface RpcThreadRow {
  id: string;
  contact_id: string;
  mailbox_id: string | null;
  subject: string | null;
  last_message_at: string;
  last_direction: "inbound" | "outbound" | null;
  is_read: boolean;
  status: string;
  contact_email: string;
  contact_domain: string | null;
  contact_first_name: string | null;
  mailbox_email: string | null;
  total_count: number | string;
}

export async function loadInboxThreads(
  supabase: SupabaseClient,
  workspaceId: string,
  filter: InboxFilter,
  rawPage: string | undefined,
): Promise<{
  threads: InboxThread[];
  total: number;
  counts: InboxCounts;
  page: number;
  totalPages: number;
}> {
  const countsResult = await supabase.rpc("inbox_counts", {
    p_workspace_id: workspaceId,
  });

  if (!countsResult.error && countsResult.data?.[0]) {
    const row = countsResult.data[0] as {
      replied_total: number | string;
      open_total: number | string;
      unread_total: number | string;
    };
    const counts: InboxCounts = {
      replied: Number(row.replied_total) || 0,
      open: Number(row.open_total) || 0,
      unread: Number(row.unread_total) || 0,
    };
    const total = totalForFilter(counts, filter);
    const { page, totalPages, offset } = resolveInboxPage(rawPage, total);

    const { data, error } = await supabase.rpc("inbox_threads", {
      p_workspace_id: workspaceId,
      p_filter: filter,
      p_limit: INBOX_PAGE_SIZE,
      p_offset: offset,
    });
    if (!error) {
      const threads = ((data ?? []) as RpcThreadRow[]).map((thread) => ({
        id: thread.id,
        contact_id: thread.contact_id,
        mailbox_id: thread.mailbox_id,
        subject: thread.subject,
        last_message_at: thread.last_message_at,
        last_direction: thread.last_direction,
        is_read: thread.is_read,
        status: thread.status,
        contacts: {
          email: thread.contact_email,
          domain: thread.contact_domain,
          first_name: thread.contact_first_name,
        },
        mailboxes: thread.mailbox_email ? { email: thread.mailbox_email } : null,
      }));
      return { threads, total, counts, page, totalPages };
    }
  }

  return loadInboxThreadsByPaging(supabase, workspaceId, filter, rawPage);
}

/**
 * The pre-0029 route, rebuilt without its ceilings: page every inbound
 * message to find replied conversations, fetch those conversations in
 * chunks, then filter, sort and slice in memory. Correct at any size the
 * 2,000,000-thread ceiling allows; the RPC path exists because this one
 * ships far more rows over the wire to reach the same answer.
 */
async function loadInboxThreadsByPaging(
  supabase: SupabaseClient,
  workspaceId: string,
  filter: InboxFilter,
  rawPage: string | undefined,
): Promise<{
  threads: InboxThread[];
  total: number;
  counts: InboxCounts;
  page: number;
  totalPages: number;
}> {
  const repliedIds: string[] = [];
  const seen = new Set<string>();

  for (let from = 0; from < INBOX_MAX_THREADS; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("messages")
      .select("conversation_id")
      .eq("workspace_id", workspaceId)
      .eq("direction", "inbound")
      .not("conversation_id", "is", null)
      .order("received_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (error) break;

    const rows = (data ?? []) as { conversation_id: string | null }[];
    for (const row of rows) {
      if (row.conversation_id && !seen.has(row.conversation_id)) {
        seen.add(row.conversation_id);
        repliedIds.push(row.conversation_id);
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }

  const all: InboxThread[] = [];
  const columns =
    "id, contact_id, mailbox_id, subject, last_message_at, last_direction, is_read, status, contacts(email, domain, first_name), mailboxes(email)";
  for (let start = 0; start < repliedIds.length; start += IN_CHUNK) {
    const { data, error } = await supabase
      .from("conversations")
      .select(columns)
      .eq("workspace_id", workspaceId)
      .in("id", repliedIds.slice(start, start + IN_CHUNK));
    if (error) break;
    all.push(...((data ?? []) as unknown as InboxThread[]));
  }

  all.sort(
    (a, b) =>
      b.last_message_at.localeCompare(a.last_message_at) || b.id.localeCompare(a.id),
  );

  const counts: InboxCounts = {
    replied: all.length,
    open: all.filter((thread) => thread.status === "open").length,
    unread: all.filter((thread) => !thread.is_read).length,
  };
  const filtered = all.filter((thread) =>
    filter === "all"
      ? true
      : filter === "unread"
        ? !thread.is_read
        : thread.status === "open",
  );
  const { page, totalPages, offset } = resolveInboxPage(rawPage, filtered.length);

  return {
    threads: filtered.slice(offset, offset + INBOX_PAGE_SIZE),
    total: filtered.length,
    counts,
    page,
    totalPages,
  };
}

export interface ThreadMessageRow {
  id: string;
  direction: "inbound" | "outbound";
  subject: string | null;
  body: string | null;
  from_email: string | null;
  to_email: string | null;
  created_at: string;
}

/**
 * Every message in one thread, oldest first, paged in 1,000-row pages.
 * The old `.limit(50)` silently dropped the tail of any longer exchange.
 */
export async function loadThreadMessages(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<ThreadMessageRow[]> {
  const collected: ThreadMessageRow[] = [];

  for (let from = 0; from < THREAD_MAX_MESSAGES; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("messages")
      .select("id, direction, subject, body, from_email, to_email, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) break;

    const rows = (data ?? []) as ThreadMessageRow[];
    collected.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }

  return collected;
}
