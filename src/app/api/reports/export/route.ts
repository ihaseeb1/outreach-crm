import { NextResponse } from "next/server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/workspace";
import { loadReportData } from "@/reports/data";
import { classifyMailbox, loadMailboxMonitor } from "@/reports/monitor";
import { MAX_REPORT_MAILBOX_WINDOW } from "@/mailboxes/volume";
import {
  parseReportBucket,
  parseReportRange,
  resolveReportRange,
} from "@/reports/ranges";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

import { workspaceDay } from "@/lib/datetime";
/**
 * CSV of the volume series for the current range — sent, replies and bounces per
 * bucket — so the numbers can be tracked outside the app. Uses the same uncapped
 * loader as the page, so the export is never clipped at 1000 rows either.
 */
export async function GET(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const range = resolveReportRange(
    parseReportRange(params.get("range")),
    new Date(),
    parseReportBucket(params.get("bucket")),
  );

  const supabase = await createSupabaseServerClient();
  const mailboxSince = new Date(
    Math.min(
      Date.parse(range.since),
      Date.now() - MAX_REPORT_MAILBOX_WINDOW * 86_400_000,
    ),
  ).toISOString();

  const report = await loadReportData(supabase, {
    workspaceId: session.workspace.id,
    since: range.since,
    days: range.days,
    bucket: range.bucket,
    mailboxSince,
  });

  const stamp = workspaceDay();
  const csv = (lines: string[], name: string) =>
    new NextResponse(`﻿${lines.join("\r\n")}`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name}"`,
      },
    });

  // The mailbox monitor: today's new / follow-up / warmup split against
  // each daily limit, replies received per mailbox per day, with health
  // and the completion state.
  if (params.get("type") === "monitor") {
    const rows = await loadMailboxMonitor(supabase, session.workspace.id);
    const header = [
      "mailbox",
      "status",
      "health",
      "score",
      "bounce_rate",
      "new_today",
      "followups_today",
      "warmup_today",
      "total_today",
      "replies_today",
      "replies_yesterday",
      "replies_7d",
      "replies_avg7_per_day",
      "reply_rate_7d_pct",
      "last_reply_at",
      "daily_limit",
      "yesterday_total",
      "avg7_per_day",
      "days_at_limit_7d",
      "backlog_due",
      "backlog_oldest_due",
      "state",
      "state_detail",
    ];
    const lines = [header.join(",")];
    for (const row of rows) {
      const state = classifyMailbox(row);
      lines.push(
        [
          row.email,
          row.isActive ? "active" : "paused",
          row.healthStatus,
          row.reputationScore ?? "",
          row.bounceRate ?? "",
          row.todayNew,
          row.todayFollowup,
          row.todayWarmup,
          row.todayTotal,
          row.repliesToday,
          row.repliesYesterday,
          row.replies7d,
          row.repliesAvg7PerDay,
          row.replyRate7dPct ?? "",
          row.lastReplyAt ?? "",
          row.dailyLimit,
          row.yesterdayTotal,
          row.avg7PerDay,
          row.daysAtLimit7d,
          row.backlogDue,
          row.backlogOldestDue ?? "",
          state.label,
          state.detail,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    return csv(lines, `mailbox-monitor-${stamp}.csv`);
  }

  // Per-mailbox volume, split outreach vs warmup, across every window.
  if (params.get("type") === "mailboxes") {
    const { data: mailboxRows } = await supabase
      .from("mailboxes")
      .select("id, email")
      .eq("workspace_id", session.workspace.id)
      .order("created_at", { ascending: true });

    const windows = [7, 14, 30, 60, 90];
    const header = [
      "mailbox",
      "today_outreach",
      "today_warmup",
      ...windows.flatMap((days) => [`${days}d_outreach`, `${days}d_warmup`]),
    ];
    const lines = [header.join(",")];
    for (const mailbox of (mailboxRows ?? []) as { id: string; email: string }[]) {
      const volume = report.volumes[mailbox.id];
      const today = volume?.today ?? { outreach: 0, warmup: 0 };
      const cells: (string | number)[] = [mailbox.email, today.outreach, today.warmup];
      for (const days of windows) {
        const window = volume?.[days] ?? { outreach: 0, warmup: 0 };
        cells.push(window.outreach, window.warmup);
      }
      lines.push(cells.map(csvCell).join(","));
    }
    return csv(lines, `mailbox-stats-${stamp}.csv`);
  }

  const header = ["bucket_start", "bucket_end", "days", "sent", "replies", "bounces"];
  const lines = [
    header.join(","),
    ...report.series.map((point) =>
      [point.date, point.endDate, point.days, point.sent, point.replies, point.bounces]
        .map(csvCell)
        .join(","),
    ),
  ];
  return csv(lines, `reports-${range.key}-${stamp}.csv`);
}
