import Link from "next/link";

import {
  ConversationPanel,
  type ThreadMessage,
} from "@/components/conversation-panel";
import { RunJobButton } from "@/components/run-job-button";
import {
  INBOX_PAGE_SIZE,
  loadInboxThreads,
  loadThreadMessages,
  parseInboxFilter,
  type InboxThread,
} from "@/mail/inbox-threads";
import { readReplyTemplates } from "@/mail/reply-templates";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { requireSession } from "@/lib/workspace";

export const dynamic = "force-dynamic";

type ConversationRow = InboxThread;

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  const params = await searchParams;
  const selectedId = typeof params.c === "string" ? params.c : null;
  const filter = parseInboxFilter(
    typeof params.filter === "string" ? params.filter : undefined,
  );
  const rawPage = typeof params.page === "string" ? params.page : undefined;

  const supabase = await createSupabaseServerClient();

  // Only threads somebody has actually written back on.
  //
  // A conversation row is created by a database trigger on the first message,
  // outbound included, so simply listing conversations put every contact we had
  // merely emailed into the inbox — 56 sent emails read as 56 "conversations"
  // with nothing in them. Filtering on last_direction would not do either: our
  // own reply would make a real thread disappear again. So the set of threads
  // with at least one received message is resolved first, and the list is drawn
  // from that — in the database now (migration 0029), paged, with exact counts
  // over every replied thread instead of the old 500-thread slice.
  const {
    threads: conversations,
    total,
    counts,
    page,
    totalPages,
  } = await loadInboxThreads(supabase, session.workspace.id, filter, rawPage);

  const conversationColumns =
    "id, contact_id, mailbox_id, subject, last_message_at, last_direction, is_read, status, contacts(email, domain, first_name), mailboxes(email)";

  const pageHref = (targetPage: number) => {
    const next = new URLSearchParams();
    next.set("filter", filter);
    next.set("page", String(targetPage));
    if (selectedId) next.set("c", selectedId);
    return `/inbox?${next.toString()}`;
  };

  const selected =
    conversations.find((row) => row.id === selectedId) ??
    (selectedId
      ? (((
          await supabase
            .from("conversations")
            .select(conversationColumns)
            .eq("id", selectedId)
            .eq("workspace_id", session.workspace.id)
            .maybeSingle()
        ).data ?? null) as unknown as ConversationRow | null)
      : null);

  let messages: ThreadMessage[] = [];
  let hasDeal = false;

  // Every mailbox that could send a reply, so the thread can be answered from a
  // different address when the original one is paused or at its limit.
  const { data: mailboxRows } = await supabase
    .from("mailboxes")
    .select("id, email")
    .eq("workspace_id", session.workspace.id)
    .eq("is_active", true)
    .neq("health_status", "paused")
    .order("created_at", { ascending: true });

  const mailboxes = (mailboxRows ?? []) as { id: string; email: string }[];

  if (selected) {
    const [messageRows, { count: dealCount }] = await Promise.all([
      // Paged, not capped at 50: a long negotiation keeps its whole tail.
      loadThreadMessages(supabase, selected.id),
      supabase
        .from("deals")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", session.workspace.id)
        .eq("contact_id", selected.contact_id),
    ]);

    messages = messageRows as ThreadMessage[];
    hasDeal = (dealCount ?? 0) > 0;

    // Opening a thread marks it read.
    if (!selected.is_read) {
      await supabase
        .from("conversations")
        .update({ is_read: true })
        .eq("id", selected.id);
    }
  }

  // Counted across every replied thread, not just the ones this filter shows —
  // an unread badge that empties when you switch tabs is worse than none.
  const unreadCount = counts.unread;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Inbox</h1>
          <p className="hint mt-1">
            Only threads someone has replied to. Emails you have merely sent stay
            out of here, as do warmup mail, bounces and autoresponders.{" "}
            {total.toLocaleString()} thread{total === 1 ? "" : "s"} in this view
            {total > 0 &&
              ` — showing ${((page - 1) * INBOX_PAGE_SIZE + 1).toLocaleString()}–${Math.min(page * INBOX_PAGE_SIZE, total).toLocaleString()}`}
            .
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {/* Unlimited: someone pressing this is waiting on one specific reply
              and cannot know which mailbox it landed in, so a cap here would
              only ever hide the answer. */}
          <RunJobButton job="inbound" label="Check for new replies" />
          {/* Recovery, not routine. Inbound mail is read from a per-mailbox UID
              checkpoint, so anything fetched during the spell when replies could
              not be saved sits behind that mark and no ordinary poll will ever
              reach it again. This re-reads the last 200 UIDs; already-saved mail
              is skipped, so pressing it twice costs nothing but time. */}
          <RunJobButton
            job="inbound"
            label="Rescan recent mail"
            extra={{ rescan: 200 }}
            variant="ghost"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {[
          { key: "open", label: `Open (${counts.open.toLocaleString()})` },
          { key: "unread", label: `Unread${unreadCount ? ` (${unreadCount.toLocaleString()})` : ""}` },
          { key: "all", label: `All (${counts.replied.toLocaleString()})` },
        ].map((tab) => (
          <Link
            key={tab.key}
            href={`/inbox?filter=${tab.key}`}
            className={`badge ${
              filter === tab.key
                ? "bg-blue-50 text-[var(--color-brand)]"
                : "bg-[var(--color-canvas)] text-[var(--color-muted)]"
            }`}
           prefetch={false}>
            {tab.label}
          </Link>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <aside className="card max-h-[70vh] overflow-y-auto">
          {conversations.length === 0 ? (
            <p className="px-4 py-6 text-sm text-[var(--color-muted)]">
              {filter === "open"
                ? "Nothing waiting. A thread appears here the moment somebody replies, and comes back if they reply again after you mark it done."
                : "No replies yet. Sent emails do not appear here — only threads a prospect has written back on."}
            </p>
          ) : (
            <ul>
              {conversations.map((row) => (
                <li key={row.id}>
                  <Link
                    href={`/inbox?filter=${filter}&page=${page}&c=${row.id}`}
                    className={`block border-b border-[var(--color-line)] px-4 py-3 hover:bg-[var(--color-canvas)] ${
                      selected?.id === row.id ? "bg-blue-50/60" : ""
                    }`}
                   prefetch={false}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`truncate text-sm ${
                          row.is_read ? "" : "font-semibold"
                        }`}
                      >
                        {row.contacts?.email ?? "Unknown"}
                      </span>
                      {!row.is_read && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-brand)]" />
                      )}
                    </div>
                    <p className="truncate text-xs text-[var(--color-muted)]">
                      {row.subject ?? "(no subject)"}
                    </p>
                    <p className="hint truncate">
                      {new Date(row.last_message_at).toLocaleString()}
                      {/* Which of the seven mailboxes this landed in — the whole
                          point of a shared inbox is not having to guess. */}
                      {row.mailboxes?.email && ` · ${row.mailboxes.email}`}
                      {row.status === "closed" && " · done"}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--color-line)] px-4 py-3">
              <span className="hint">
                Page {page} of {totalPages.toLocaleString()}
              </span>
              <div className="flex gap-2">
                {page > 1 && (
                  <Link className="btn-secondary" href={pageHref(page - 1)} prefetch={false}>
                    Previous
                  </Link>
                )}
                {page < totalPages && (
                  <Link className="btn-secondary" href={pageHref(page + 1)} prefetch={false}>
                    Next
                  </Link>
                )}
              </div>
            </div>
          )}
        </aside>

        <section>
          {!selected ? (
            <p className="card card-pad text-sm text-[var(--color-muted)]">
              Select a conversation to read it and reply.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="card card-pad">
                <h2 className="font-medium">{selected.contacts?.email}</h2>
                <p className="hint">
                  {selected.contacts?.domain ?? "—"} ·{" "}
                  {selected.subject ?? "(no subject)"}
                </p>
                <p className="hint mt-1">
                  Received by{" "}
                  <strong className="text-[var(--color-ink)]">
                    {selected.mailboxes?.email ?? "an unknown mailbox"}
                  </strong>
                  {selected.status === "closed" && " · marked done"}
                </p>
              </div>

              <ConversationPanel
                conversationId={selected.id}
                contactId={selected.contact_id}
                contactEmail={selected.contacts?.email ?? ""}
                threadMailboxId={selected.mailbox_id}
                threadMailboxEmail={selected.mailboxes?.email ?? null}
                mailboxes={mailboxes}
                domain={selected.contacts?.domain ?? ""}
                isRead
                status={selected.status}
                messages={messages}
                hasDeal={hasDeal}
                templates={readReplyTemplates(session.workspace.settings)}
                firstName={selected.contacts?.first_name ?? null}
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
