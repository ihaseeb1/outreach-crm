/**
 * The mailbox monitor: is every mailbox active, healthy, and completing
 * its daily limit — and if not, why not?
 *
 * Numbers come from the `mailbox_monitor` RPC (migration 0032/0033),
 * counted in the database on the Pakistan day so they agree with the
 * daily-limit counter. If the function is missing (code shipped before
 * the SQL), the fallback counts today's rows directly — today can hold
 * at most a few hundred sends, so the row cap cannot bite there; only
 * the backlog count is approximate in the fallback.
 *
 * The state classification is pure so the smoke tests pin it down: a
 * mailbox that ends the day at 5/20 because its limit equals its
 * warmup goal is a different problem from one at 5/20 with 80
 * follow-ups pinned to it, and the monitor must say which.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { startOfWorkspaceDay, zonedHourFloat } from "@/lib/datetime";

export interface MailboxMonitorRow {
  mailboxId: string;
  email: string;
  isActive: boolean;
  healthStatus: string;
  dailyLimit: number;
  warmupEnabled: boolean;
  warmupTarget: number;
  todayNew: number;
  todayFollowup: number;
  todayWarmup: number;
  todayTotal: number;
  yesterdayTotal: number;
  avg7PerDay: number;
  daysAtLimit7d: number;
  backlogDue: number;
  backlogOldestDue: string | null;
  activeCampaigns: number;
  reputationScore: number | null;
  bounceRate: number | null;
  lastSendAt: string | null;
  lastWarmupAt: string | null;
  lastError: string | null;
}

export interface MailboxMonitorSummary {
  total: number;
  active: number;
  healthy: number;
  capacityToday: number;
  sentToday: number;
  newToday: number;
  followupToday: number;
  warmupToday: number;
  backlogDue: number;
}

export async function loadMailboxMonitor(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<MailboxMonitorRow[]> {
  const { data, error } = await supabase.rpc("mailbox_monitor", {
    p_workspace: workspaceId,
  });
  if (!error && data) {
    return (data as Record<string, unknown>[]).map(fromRpcRow);
  }
  return loadFromRows(supabase, workspaceId);
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function fromRpcRow(row: Record<string, unknown>): MailboxMonitorRow {
  return {
    mailboxId: String(row.mailbox_id),
    email: String(row.email),
    isActive: row.is_active === true,
    healthStatus: String(row.health_status ?? "healthy"),
    dailyLimit: num(row.daily_limit),
    warmupEnabled: row.warmup_enabled === true,
    warmupTarget: num(row.warmup_target),
    todayNew: num(row.today_new),
    todayFollowup: num(row.today_followup),
    todayWarmup: num(row.today_warmup),
    todayTotal: num(row.today_total),
    yesterdayTotal: num(row.yesterday_total),
    avg7PerDay: num(row.avg7_per_day),
    daysAtLimit7d: num(row.days_at_limit_7d),
    backlogDue: num(row.backlog_due),
    backlogOldestDue: (row.backlog_oldest_due as string | null) ?? null,
    activeCampaigns: num(row.active_campaigns),
    reputationScore:
      row.reputation_score === null || row.reputation_score === undefined
        ? null
        : num(row.reputation_score),
    bounceRate:
      row.bounce_rate === null || row.bounce_rate === undefined
        ? null
        : num(row.bounce_rate),
    lastSendAt: (row.last_send_at as string | null) ?? null,
    lastWarmupAt: (row.last_warmup_at as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
  };
}

async function loadFromRows(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<MailboxMonitorRow[]> {
  const [{ data: mailboxRows }, { data: healthRows }, { data: sentRows }, { data: warmupRows }, { data: campaignRows }] =
    await Promise.all([
      supabase
        .from("mailboxes")
        .select(
          "id, email, is_active, health_status, daily_limit, last_send_at, last_warmup_at, last_error",
        )
        .eq("workspace_id", workspaceId)
        .order("email", { ascending: true }),
      supabase
        .from("mailbox_health")
        .select("mailbox_id, reputation_score, bounce_rate, date")
        .eq("workspace_id", workspaceId)
        .order("date", { ascending: false })
        .limit(200),
      supabase
        .from("messages")
        .select("mailbox_id, is_warmup, step_number, kind:meta->>kind")
        .eq("workspace_id", workspaceId)
        .eq("direction", "outbound")
        .eq("status", "sent")
        .gte("sent_at", startOfWorkspaceDay().toISOString())
        .limit(5000),
      supabase.from("warmup_settings").select("mailbox_id, enabled, target_daily_volume"),
      supabase
        .from("campaigns")
        .select("id, mailbox_ids")
        .eq("workspace_id", workspaceId)
        .eq("status", "active"),
    ]);

  const health = new Map<string, { reputation_score: number; bounce_rate: number }>();
  for (const row of (healthRows ?? []) as { mailbox_id: string; reputation_score: number; bounce_rate: number }[]) {
    if (!health.has(row.mailbox_id)) health.set(row.mailbox_id, row);
  }
  const warmup = new Map(
    ((warmupRows ?? []) as { mailbox_id: string; enabled: boolean; target_daily_volume: number }[]).map(
      (row) => [row.mailbox_id, row],
    ),
  );
  const campaigns = (campaignRows ?? []) as { id: string; mailbox_ids: string[] | null }[];

  const counts = new Map<string, { newSends: number; followups: number; warmup: number; total: number }>();
  for (const row of (sentRows ?? []) as {
    mailbox_id: string | null;
    is_warmup: boolean | null;
    step_number: number | null;
    kind: string | null;
  }[]) {
    if (!row.mailbox_id) continue;
    const entry = counts.get(row.mailbox_id) ?? { newSends: 0, followups: 0, warmup: 0, total: 0 };
    entry.total += 1;
    if (row.is_warmup === true || row.kind === "warmup") entry.warmup += 1;
    else if (row.step_number === 1) entry.newSends += 1;
    else if ((row.step_number ?? 0) >= 2) entry.followups += 1;
    counts.set(row.mailbox_id, entry);
  }

  return ((mailboxRows ?? []) as Record<string, unknown>[]).map((row) => {
    const id = String(row.id);
    const entry = counts.get(id) ?? { newSends: 0, followups: 0, warmup: 0, total: 0 };
    const healthRow = health.get(id);
    const warmupRow = warmup.get(id);
    return {
      mailboxId: id,
      email: String(row.email),
      isActive: row.is_active === true,
      healthStatus: String(row.health_status ?? "healthy"),
      dailyLimit: num(row.daily_limit),
      warmupEnabled: warmupRow?.enabled ?? false,
      warmupTarget: warmupRow?.target_daily_volume ?? 0,
      todayNew: entry.newSends,
      todayFollowup: entry.followups,
      todayWarmup: entry.warmup,
      todayTotal: entry.total,
      yesterdayTotal: 0,
      avg7PerDay: 0,
      daysAtLimit7d: 0,
      backlogDue: 0,
      backlogOldestDue: null,
      activeCampaigns: campaigns.filter(
        (campaign) =>
          !Array.isArray(campaign.mailbox_ids) ||
          campaign.mailbox_ids.length === 0 ||
          campaign.mailbox_ids.includes(id),
      ).length,
      reputationScore: healthRow ? num(healthRow.reputation_score) : null,
      bounceRate: healthRow ? num(healthRow.bounce_rate) : null,
      lastSendAt: (row.last_send_at as string | null) ?? null,
      lastWarmupAt: (row.last_warmup_at as string | null) ?? null,
      lastError: (row.last_error as string | null) ?? null,
    };
  });
}

export function summariseMonitor(rows: MailboxMonitorRow[]): MailboxMonitorSummary {
  const active = rows.filter((row) => row.isActive && row.healthStatus !== "paused");
  return {
    total: rows.length,
    active: rows.filter((row) => row.isActive).length,
    healthy: rows.filter((row) => row.isActive && row.healthStatus === "healthy").length,
    capacityToday: active.reduce((sum, row) => sum + row.dailyLimit, 0),
    sentToday: rows.reduce((sum, row) => sum + row.todayTotal, 0),
    newToday: rows.reduce((sum, row) => sum + row.todayNew, 0),
    followupToday: rows.reduce((sum, row) => sum + row.todayFollowup, 0),
    warmupToday: rows.reduce((sum, row) => sum + row.todayWarmup, 0),
    backlogDue: rows.reduce((sum, row) => sum + row.backlogDue, 0),
  };
}

export type MonitorTone = "ok" | "warn" | "bad" | "muted";

export interface MonitorState {
  label: string;
  detail: string;
  tone: MonitorTone;
}

/** Outreach slots a mailbox has today after the warmup split. */
export function outreachCapOf(row: MailboxMonitorRow): number {
  return Math.max(0, row.dailyLimit - (row.warmupEnabled ? row.warmupTarget : 0));
}

function ageLabel(iso: string | null, now: Date): string {
  if (!iso) return "";
  const days = Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return "due today";
  return `oldest ${days}d overdue`;
}

/**
 * One mailbox, one verdict. Order is deliberate: configuration blocks
 * (paused, warmup-only, no campaign) explain a zero better than pace
 * does, and "at limit" is only good news when the mailbox could send.
 */
export function classifyMailbox(
  row: MailboxMonitorRow,
  now: Date = new Date(),
): MonitorState {
  if (!row.isActive) {
    return { label: "Paused", detail: "Switched off — sends nothing", tone: "muted" };
  }
  if (row.healthStatus === "paused") {
    return {
      label: "Health-paused",
      detail: "Blocked by the health guard — warmup only until it recovers",
      tone: "bad",
    };
  }
  if (outreachCapOf(row) <= 0) {
    return {
      label: "Warmup-only",
      detail: `Limit ${row.dailyLimit} = warmup goal ${row.warmupTarget} — no outreach slots`,
      tone: "warn",
    };
  }
  if (row.activeCampaigns === 0) {
    return {
      label: "No campaign",
      detail: "Not in any active campaign's Send-from list",
      tone: "warn",
    };
  }
  if (row.todayTotal >= row.dailyLimit && row.dailyLimit > 0) {
    return { label: "At limit", detail: "Daily limit complete", tone: "ok" };
  }

  // Pace against the 01:00–24:00 Pakistan send window: by mid-window a
  // mailbox with work waiting should be roughly half done.
  const hour = zonedHourFloat(now);
  const elapsed = Math.min(1, Math.max(0, (hour - 1) / 23));
  const expected = row.dailyLimit * elapsed;
  const backlogNote =
    row.backlogDue > 0
      ? `${row.backlogDue} follow-up${row.backlogDue === 1 ? "" : "s"} due · ${ageLabel(row.backlogOldestDue, now)}`
      : "No follow-ups waiting";

  if (row.backlogDue > 0 && row.todayTotal < expected - 2) {
    return { label: "Behind", detail: backlogNote, tone: "warn" };
  }
  if (row.todayTotal === 0 && hour >= 7) {
    return {
      label: "Idle today",
      detail: row.backlogDue > 0 ? backlogNote : "Nothing sent yet and nothing due",
      tone: "warn",
    };
  }
  if (row.healthStatus === "warning") {
    return {
      label: "Warning",
      detail: "Last-resort for outreach until health recovers",
      tone: "warn",
    };
  }
  return { label: "On track", detail: backlogNote, tone: "ok" };
}
