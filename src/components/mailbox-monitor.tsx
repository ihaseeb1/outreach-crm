import {
  classifyMailbox,
  outreachCapOf,
  summariseMonitor,
  type MailboxMonitorRow,
  type MonitorTone,
} from "@/reports/monitor";
import { fmtDateTime } from "@/lib/datetime";

const HEALTH_STYLES: Record<string, string> = {
  healthy: "bg-green-50 text-[var(--color-ok)]",
  warning: "bg-amber-50 text-[var(--color-warn)]",
  paused: "bg-red-50 text-[var(--color-danger)]",
};

const TONE_STYLES: Record<MonitorTone, string> = {
  ok: "bg-green-50 text-[var(--color-ok)]",
  warn: "bg-amber-50 text-[var(--color-warn)]",
  bad: "bg-red-50 text-[var(--color-danger)]",
  muted: "bg-gray-100 text-gray-700",
};

const BAR_COLORS: Record<MonitorTone, string> = {
  ok: "var(--color-ok)",
  warn: "var(--color-warn)",
  bad: "var(--color-danger)",
  muted: "#9ca3af",
};

/**
 * The mailbox monitor (owner request 2026-12-16): every mailbox's
 * active/healthy state and today's sends split into new, follow-up and
 * warmup against its daily limit, with the reason when a mailbox is
 * not completing its limit — plus the replies each mailbox received
 * per day (today, yesterday, 7-day average and rate). Server-rendered
 * from the mailbox_monitor RPC; "today" is the Pakistan day the limit
 * counter uses.
 */
export function MailboxMonitor({ rows }: { rows: MailboxMonitorRow[] }) {
  const summary = summariseMonitor(rows);
  const now = new Date();

  return (
    <section className="card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-line)] px-5 py-3">
        <div>
          <h2 className="text-sm font-semibold">Mailbox monitor — today</h2>
          <p className="hint mt-0.5">
            Active &amp; healthy mailboxes, warmup and outreach sends against
            each daily limit, and replies received per mailbox · Pakistan day
          </p>
        </div>
        <a
          className="text-xs text-[var(--color-brand)] hover:underline"
          href="/api/reports/export?type=monitor"
        >
          Export CSV
        </a>
      </div>

      <div className="grid grid-cols-2 gap-4 border-b border-[var(--color-line)] px-5 py-4 sm:grid-cols-5">
        <SummaryStat
          label="Active mailboxes"
          value={`${summary.active} / ${summary.total}`}
          note={`${summary.healthy} healthy`}
        />
        <SummaryStat
          label="Sent today"
          value={`${summary.sentToday.toLocaleString()} / ${summary.capacityToday.toLocaleString()}`}
          note="of today's combined limit"
        />
        <SummaryStat
          label="New · Follow-ups · Warmup"
          value={`${summary.newToday} · ${summary.followupToday} · ${summary.warmupToday}`}
          note="today's split across all mailboxes"
        />
        <SummaryStat
          label="Replies today"
          value={summary.repliesToday.toLocaleString()}
          note={`received today · ${summary.repliesYesterday} yesterday`}
        />
        <SummaryStat
          label="Follow-ups due"
          value={summary.backlogDue.toLocaleString()}
          note="waiting on their mailboxes"
        />
      </div>

      {rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-[var(--color-muted)]">
          No mailboxes connected.
        </p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Mailbox</th>
                  <th>Status</th>
                  <th>Health</th>
                  <th>New</th>
                  <th>Follow-ups</th>
                  <th>Warmup</th>
                  <th>Replies</th>
                  <th>Today / limit</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const state = classifyMailbox(row, now);
                  const percent =
                    row.dailyLimit > 0
                      ? Math.min(100, Math.round((row.todayTotal / row.dailyLimit) * 100))
                      : 0;
                  return (
                    <tr key={row.mailboxId}>
                      <td className="font-medium">
                        {row.email}
                        <span className="hint block font-normal">
                          {row.activeCampaigns} active campaign
                          {row.activeCampaigns === 1 ? "" : "s"} · outreach cap{" "}
                          {outreachCapOf(row)}
                          {row.warmupEnabled ? ` + warmup ${row.warmupTarget}` : ""}
                        </span>
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            row.isActive
                              ? "bg-green-50 text-[var(--color-ok)]"
                              : "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {row.isActive ? "active" : "paused"}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${HEALTH_STYLES[row.healthStatus] ?? ""}`}>
                          {row.healthStatus}
                        </span>
                        <span className="hint block">
                          {row.reputationScore === null
                            ? "score —"
                            : `${row.reputationScore}/100`}
                          {row.bounceRate === null
                            ? ""
                            : ` · ${(row.bounceRate * 100).toFixed(1)}% bounce`}
                        </span>
                      </td>
                      <td>{row.todayNew.toLocaleString()}</td>
                      <td>{row.todayFollowup.toLocaleString()}</td>
                      <td>{row.todayWarmup.toLocaleString()}</td>
                      <td>
                        <span className="tabular-nums font-medium">
                          {row.repliesToday.toLocaleString()}
                        </span>
                        <span className="hint block">
                          yesterday {row.repliesYesterday} · 7-day avg{" "}
                          {row.repliesAvg7PerDay.toFixed(1)}/day
                          {row.replyRate7dPct === null
                            ? ""
                            : ` · ${row.replyRate7dPct.toFixed(1)}% reply rate (7d)`}
                        </span>
                        {row.lastReplyAt && (
                          <span className="hint block">
                            last reply {fmtDateTime(row.lastReplyAt)}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="tabular-nums">
                          {row.todayTotal} / {row.dailyLimit}
                        </span>
                        <span className="hint"> · {percent}%</span>
                        <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-[var(--color-canvas)]">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${percent}%`,
                              background: BAR_COLORS[state.tone],
                            }}
                          />
                        </div>
                        <span className="hint block">
                          yesterday {row.yesterdayTotal} · 7-day avg{" "}
                          {row.avg7PerDay.toFixed(1)} · at limit{" "}
                          {row.daysAtLimit7d}/7 days
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${TONE_STYLES[state.tone]}`}>
                          {state.label}
                        </span>
                        <span className="hint block">{state.detail}</span>
                        {row.lastSendAt && (
                          <span className="hint block">
                            last send {fmtDateTime(row.lastSendAt)}
                          </span>
                        )}
                        {row.lastError && (
                          <span className="hint block text-[var(--color-danger)]">
                            {row.lastError}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="hint border-t border-[var(--color-line)] px-5 py-3">
            Warmup sends interleaved with outreach through the day and spends
            the same daily limit — a 20/day mailbox sends 15 outreach + 5
            warmup. Five outreach slots per mailbox are reserved for new
            (step-1) emails so follow-ups cannot starve first touches, and
            warmup slots it cannot reach before midnight convert to outreach
            so the limit completes. “Behind” compares sends so far with the
            share of the 1 AM–midnight window already elapsed. Replies count
            real inbound replies received that Pakistan day on each mailbox —
            bounces, auto-replies and warmup mail never count — and the 7-day
            reply rate divides replies received in the last 7 complete days
            by outreach sent in the same window.
          </p>
        </>
      )}
    </section>
  );
}

function SummaryStat({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div>
      <p className="hint">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="hint">{note}</p>
    </div>
  );
}
