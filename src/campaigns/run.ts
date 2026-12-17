import type { SupabaseClient } from "@supabase/supabase-js";

import { logActivity } from "@/lib/activity";
import {
  isWithinSendWindow,
  nextSendAt,
  resolveWindow,
  type ResolvedWindow,
} from "@/campaigns/schedule";
import {
  eligibleMailboxes,
  lastSharedSendAt,
  mailboxForContact,
  recordSend,
  type RotationMailbox,
} from "@/campaigns/rotation";
import { followupMaySend, orderByPriority } from "@/campaigns/priority";
import { effectiveOutreachLimit, sendingAllowance } from "@/warmup/plan";
import { startOfWorkspaceDay, workspaceDay } from "@/lib/datetime";
import { contactVars, renderTemplate } from "@/mail/template";
import { fetchSendingConfig, sendEmail } from "@/mail/send";
import type { TrackingMode } from "@/mail/tracking-summary";
import type {
  Campaign,
  CampaignContact,
  Contact,
  SequenceStep,
} from "@/types/db";

/**
 * The campaign runner.
 *
 * A bounded batch: claim due contacts, send at most `limit` emails, return.
 * Everything it needs is in Postgres, so a timeout mid-run loses nothing — the
 * claim lock expires and the contact is picked up on the next tick.
 *
 * Sends are gated by (in order): campaign status, the sending window, the
 * per-mailbox daily limit and rest gap, and finally canSend() inside sendEmail.
 */

export interface CampaignBatchResult {
  sent: number;
  skipped: number;
  failed: number;
  completed: number;
  stopped: number;
  notes: string[];
}

const MAX_ATTEMPTS = 3;

/** Leaves headroom under the 60s function limit for the final send to finish. */
const BATCH_BUDGET_MS = 45_000;

export async function runCampaignBatch(
  supabase: SupabaseClient,
  options: {
    limit?: number;
    workspaceId?: string;
    campaignId?: string;
    /**
     * Send even though the clock is outside the campaign's window.
     *
     * Only ever set from an explicit human "send now" — never by the cron. The
     * window exists to stop *unattended* sends landing at bad hours; somebody
     * pressing the button has already made that call, and refusing them means
     * an overnight schedule cannot be tested until overnight.
     */
    ignoreWindow?: boolean;
  } = {},
): Promise<CampaignBatchResult> {
  const budget = options.limit ?? 10;
  const result: CampaignBatchResult = {
    sent: 0,
    skipped: 0,
    failed: 0,
    completed: 0,
    stopped: 0,
    notes: [],
  };

  let query = supabase.from("campaigns").select("*").eq("status", "active");
  if (options.workspaceId) query = query.eq("workspace_id", options.workspaceId);
  if (options.campaignId) query = query.eq("id", options.campaignId);

  const { data: campaignRows } = await query;
  const campaigns = (campaignRows ?? []) as Campaign[];

  const now = new Date();
  const ignoreWindow = options.ignoreWindow ?? false;

  // First pass: which campaigns may send this tick. A campaign outside its
  // window is skipped (noted) unless this is a manual, window-ignoring run.
  const windows = new Map<string, ResolvedWindow>();
  const sendable: Campaign[] = [];
  for (const campaign of campaigns) {
    const window = resolveWindow(campaign.settings);
    const inWindow = isWithinSendWindow(now, window);
    if (!ignoreWindow && !inWindow) {
      result.notes.push(`${campaign.name}: outside sending window`);
      continue;
    }
    if (ignoreWindow && !inWindow) {
      result.notes.push(
        `${campaign.name}: sent outside the window because this was a manual run`,
      );
    }
    windows.set(campaign.id, window);
    sendable.push(campaign);
  }

  // Gather every due contact across all sendable campaigns, then order them so
  // follow-ups (step >= 2) spend the tick's quota before any first-touch, and
  // so one freshly-enrolled campaign cannot starve the others (spec §2). The
  // ordering is a pure function; see campaigns/priority.ts.
  //
  // Egress guard (2026-12-16): mailboxes are loaded BEFORE the due list. When
  // no mailbox in a campaign's pool is eligible (all resting or at their daily
  // limit), nothing can send this tick, so the due-list read — and the whole
  // per-contact claim/read/release walk below — is skipped entirely. With a
  // 60+ minute shared send gap, most 5-minute ticks are resting ticks; paying
  // the full walk on each one burned ~3.8 GB/month of Supabase egress and
  // tripped the free-tier Fair Use restriction. Eligibility is the same pure
  // in-memory check the send path uses, so send semantics are unchanged.
  const due: CampaignContact[] = [];
  const mailboxPools = new Map<string, MailboxPool>();
  // Egress guard (2026-12-16 quota watch): every campaign pool in a
  // workspace needs the same warmup + sent-today tier rows. Fetch them
  // once per workspace per tick instead of once per campaign (11x).
  const tierCache: PoolTierCache = new Map();
  for (const campaign of sendable) {
    const pool = await loadMailboxes(supabase, campaign, tierCache);
    mailboxPools.set(campaign.id, pool);
    if (pool.mailboxes.length === 0) {
      result.notes.push(`${campaign.name}: no usable mailbox`);
      continue;
    }
    if (eligibleMailboxes(pool.mailboxes).length === 0) {
      result.notes.push(`${campaign.name}: all mailboxes resting or at limit`);
      continue;
    }
    const rows = await loadDueContacts(supabase, campaign, budget, ignoreWindow);
    due.push(...rows);
  }
  const ordered = orderByPriority(due);

  // First-touch reserve bookkeeping (priority.ts): which due step-1
  // contacts remain unserved, so a follow-up can tell whether holding
  // its mailbox's reserve slots would waste them. A step-1 contact is
  // "servable" by a mailbox when its campaign's pool includes it.
  const step1DueByCampaign = new Map<string, number>();
  for (const entry of ordered) {
    if (entry.current_step === 0) {
      step1DueByCampaign.set(
        entry.campaign_id,
        (step1DueByCampaign.get(entry.campaign_id) ?? 0) + 1,
      );
    }
  }
  const step1ServableBy = (mailboxId: string): boolean => {
    for (const [campaignId, count] of step1DueByCampaign) {
      if (count <= 0) continue;
      const pool = mailboxPools.get(campaignId);
      if (pool?.mailboxes.some((mailbox) => mailbox.id === mailboxId)) {
        return true;
      }
    }
    return false;
  };

  // Second pass: process in priority order until the tick's send budget is
  // spent. Per-campaign resources (steps, mailboxes, sending config) are loaded
  // once and cached — an unusable campaign caches as null so its remaining
  // contacts are skipped without re-querying.
  const contexts = new Map<string, CampaignContext | null>();
  let remaining = budget;

  // Stops the batch before the 60s function limit so a larger budget can never
  // cut a send off mid-flight — the unsent contacts stay due for the next tick.
  // This bounds work per invocation; it does not touch any mailbox's send gap.
  const startedMs = Date.now();

  for (const entry of ordered) {
    if (remaining <= 0 || Date.now() - startedMs > BATCH_BUDGET_MS) break;

    let ctx = contexts.get(entry.campaign_id);
    if (ctx === undefined) {
      const campaign = sendable.find((c) => c.id === entry.campaign_id);
      ctx = campaign
        ? await loadCampaignContext(
            supabase,
            campaign,
            windows.get(campaign.id) ?? resolveWindow(campaign.settings),
            result,
            mailboxPools.get(campaign.id),
            tierCache,
          )
        : null;
      contexts.set(entry.campaign_id, ctx);
    }
    if (!ctx) continue; // no steps or no mailbox — note already recorded

    // Egress guard: resolve the mailbox in memory BEFORE claiming. The claim
    // RPC, contact read, reply-guard read and release RPC are only paid when
    // a mailbox can actually send to this contact right now. A resting
    // assigned mailbox still waits (mailboxForContact semantics unchanged);
    // the contact simply stays due for the next tick without any queries.
    const { mailbox: preMailbox } = mailboxForContact(
      entry.mailbox_id,
      ctx.mailboxes,
      { preferHealthy: true, followupDueAt: entry.next_send_at },
    );
    if (!preMailbox) {
      result.skipped += 1;
      continue;
    }

    // First-touch reserve: a follow-up that would spend its mailbox's
    // last reserved slots waits while a due step-1 send could use them.
    // The contact stays due; the step-1 send later in this same ordered
    // batch (or the next tick) takes the slot, and the follow-up sends
    // once the reserve is no longer needed. Manual "send now" bypasses
    // this — a human pressing send has made the call.
    if (entry.current_step >= 1 && !ignoreWindow) {
      const tier = ctx.tiers.get(preMailbox.id);
      if (
        tier &&
        !followupMaySend({
          followupsSentToday: tier.followupsSentToday,
          outreachCap: tier.outreachCap,
          step1Servable: step1ServableBy(preMailbox.id),
        })
      ) {
        result.skipped += 1;
        continue;
      }
    }

    const { data: claimed } = await supabase.rpc("campaign_contact_claim", {
      contact_row: entry.id,
      lock_seconds: 300,
    });
    if (claimed !== true) continue;

    const outcome = await processCampaignContact(supabase, {
      campaign: ctx.campaign,
      entry,
      steps: ctx.steps,
      mailboxes: ctx.mailboxes,
      tiers: ctx.tiers,
      window: ctx.window,
      postalAddress: ctx.postalAddress,
      tracking: ctx.tracking,
    });

    switch (outcome) {
      case "sent":
        result.sent += 1;
        remaining -= 1;
        if (entry.current_step === 0) {
          step1DueByCampaign.set(
            entry.campaign_id,
            Math.max(0, (step1DueByCampaign.get(entry.campaign_id) ?? 0) - 1),
          );
        }
        break;
      case "completed":
        result.completed += 1;
        break;
      case "stopped":
        result.stopped += 1;
        break;
      case "failed":
        result.failed += 1;
        break;
      default:
        result.skipped += 1;
    }
  }

  return result;
}

/** The due, unclaimed contacts for one campaign — capped so a big campaign
 * cannot pull the whole table into memory. Ordering across campaigns is done
 * afterwards by orderByPriority; the SQL order here only bounds *which* rows
 * a cap of budget*2 keeps (the oldest-due ones). */
async function loadDueContacts(
  supabase: SupabaseClient,
  campaign: Campaign,
  budget: number,
  ignoreWindow: boolean,
): Promise<CampaignContact[]> {
  const iso = new Date().toISOString();

  let dueQuery = supabase
    .from("campaign_contacts")
    .select("*")
    .eq("campaign_id", campaign.id)
    .in("status", ["pending", "active"])
    .or(`locked_until.is.null,locked_until.lt.${iso}`)
    .order("next_send_at", { ascending: true })
    .limit(budget * 2);

  if (ignoreWindow) {
    // Enrolment parks a contact's first send at the next window opening, so a
    // 1am-Monday campaign has nothing "due" until Monday. A manual start also
    // releases contacts that have never been sent to (current_step 0).
    //
    // Follow-ups deliberately keep their next_send_at: that timestamp encodes
    // the wait between steps, and firing step 2 early would chase somebody a
    // day after first contact.
    dueQuery = dueQuery.or(`next_send_at.lte.${iso},current_step.eq.0`);
  } else {
    dueQuery = dueQuery.lte("next_send_at", iso);
  }

  const { data } = await dueQuery;
  return (data ?? []) as CampaignContact[];
}

/** Per-mailbox send tiers for today, for the first-touch reserve. */
export interface MailboxTierCounts {
  /** Step-1 sends today. */
  newSentToday: number;
  /** Step >= 2 sends today. */
  followupsSentToday: number;
  /** Outreach cap today after the warmup split (new + follow-ups). */
  outreachCap: number;
}

export interface MailboxPool {
  mailboxes: RotationMailbox[];
  tiers: Map<string, MailboxTierCounts>;
}

interface CampaignContext {
  campaign: Campaign;
  window: ResolvedWindow;
  steps: SequenceStep[];
  mailboxes: RotationMailbox[];
  tiers: Map<string, MailboxTierCounts>;
  postalAddress: string | null;
  tracking: TrackingMode;
}

/** Loads everything a campaign needs to send: its steps, its usable mailbox
 * pool, and the workspace's postal address + tracking mode (read once so
 * sendEmail does not re-fetch per contact). Returns null — and records why —
 * when the campaign has no steps or no usable mailbox. */
async function loadCampaignContext(
  supabase: SupabaseClient,
  campaign: Campaign,
  window: ResolvedWindow,
  result: CampaignBatchResult,
  preloadedPool?: MailboxPool,
  tierCache?: PoolTierCache,
): Promise<CampaignContext | null> {
  const steps = await loadSteps(supabase, campaign.id);
  if (steps.length === 0) {
    result.notes.push(`${campaign.name}: no sequence steps`);
    return null;
  }

  const pool =
    preloadedPool ?? (await loadMailboxes(supabase, campaign, tierCache));
  if (pool.mailboxes.length === 0) {
    result.notes.push(`${campaign.name}: no usable mailbox`);
    return null;
  }

  const { postalAddress, tracking } = await fetchSendingConfig(
    supabase,
    campaign.workspace_id,
  );

  return {
    campaign,
    window,
    steps,
    mailboxes: pool.mailboxes,
    tiers: pool.tiers,
    postalAddress,
    tracking,
  };
}

type ContactOutcome = "sent" | "completed" | "stopped" | "failed" | "skipped";

interface ProcessInput {
  campaign: Campaign;
  entry: CampaignContact;
  steps: SequenceStep[];
  mailboxes: RotationMailbox[];
  tiers: Map<string, MailboxTierCounts>;
  window: ResolvedWindow;
  postalAddress: string | null;
  tracking: TrackingMode;
}

async function processCampaignContact(
  supabase: SupabaseClient,
  input: ProcessInput,
): Promise<ContactOutcome> {
  const { campaign, entry, steps, mailboxes, window } = input;
  const release = () => supabase.rpc("campaign_contact_release", { contact_row: entry.id });

  const stepNumber = entry.current_step + 1;
  const step = steps.find((candidate) => candidate.step_number === stepNumber);

  // Sequence exhausted — the contact simply never replied.
  if (!step) {
    await supabase
      .from("campaign_contacts")
      .update({
        status: "completed",
        next_send_at: null,
        locked_until: null,
      })
      .eq("id", entry.id);
    return "completed";
  }

  // Only the fields the send path reads (contactVars + addressing) —
  // contacts.* also ships meta/notes on every send (egress guard 2026-12-16).
  const { data: contactRow } = await supabase
    .from("contacts")
    .select("id, email, first_name, last_name, website, domain, phone")
    .eq("id", entry.contact_id)
    .maybeSingle();

  if (!contactRow) {
    await supabase
      .from("campaign_contacts")
      .update({ status: "failed", last_error: "Contact no longer exists.", locked_until: null })
      .eq("id", entry.id);
    return "failed";
  }
  const contact = contactRow as Contact;

  // Reply guard: if the contact replied since being enrolled and the inbound
  // poller missed it (linking failure, race, whatever), stop here instead of
  // sending another step. The inbound handler does this too; this is the
  // belt-and-braces check at the last moment before an email goes out.
  //
  // Uses ilike (case-insensitive) because contact emails stored with mixed
  // case would otherwise miss replies from the lowercased from_email.
  // Also matches on contact_id, catching replies linked to the contact even
  // if the from address differs in case or formatting.
  const normalizedEmail = contact.email.toLowerCase();
  const { data: replyRow } = await supabase
    .from("messages")
    .select("id")
    .eq("workspace_id", campaign.workspace_id)
    .eq("direction", "inbound")
    .eq("is_bounce", false)
    .eq("is_auto_reply", false)
    .or(`contact_id.eq.${entry.contact_id},from_email.ilike.${normalizedEmail}`)
    .limit(1)
    .maybeSingle();

  if (replyRow) {
    await supabase
      .from("campaign_contacts")
      .update({
        status: "replied",
        replied_at: new Date().toISOString(),
        next_send_at: null,
        locked_until: null,
        paused_reason: "Contact replied (caught at send time)",
      })
      .eq("id", entry.id);
    // Also suppress, mirroring the inbound handler: a reply retires the
    // address from the cold-sending pool for good.
    const { suppressEmail } = await import("@/mail/suppressions");
    await suppressEmail(supabase, {
      workspaceId: campaign.workspace_id,
      email: contact.email,
      reason: "replied",
      source: "campaign:send_time_guard",
      meta: { campaign: campaign.name, auto: true },
    });
    await logActivity(supabase, {
      workspaceId: campaign.workspace_id,
      action: "campaign.reply_stop",
      entityType: "contact",
      entityId: contact.id,
      meta: { campaign: campaign.name, step: stepNumber, caught_at: "send_time" },
    });
    return "stopped";
  }

  const { mailbox, waiting, switched, switchReason } = mailboxForContact(
    entry.mailbox_id,
    mailboxes,
    // Health protection 2026-10-03: prefer healthy mailboxes; warning-health
    // ones are last-resort fallback only. Reverts the 2026-09-29 decision
    // (preferHealthy: false) after 41 bounces in one day pushed 9 mailboxes
    // to warning and 2 to paused — pushing cold outreach through warning
    // boxes worsens their reputation.
    { preferHealthy: true, followupDueAt: entry.next_send_at },
  );
  if (!mailbox) {
    // Either every mailbox is at its limit / resting, or the assigned one is.
    // Leave the contact due and try again on the next tick.
    await release();
    return "skipped";
  }
  void waiting;

  if (switched) {
    // The mailbox this contact was on is paused/gone, or this step is
    // long overdue and that mailbox is at today's cap. The send below
    // writes the new mailbox_id, so every later step follows it too.
    await logActivity(supabase, {
      workspaceId: campaign.workspace_id,
      action: "campaign.mailbox_switched",
      entityType: "contact",
      entityId: entry.contact_id,
      meta: {
        campaign: campaign.name,
        step: stepNumber,
        from_mailbox: entry.mailbox_id,
        to_mailbox: mailbox.id,
        reason:
          switchReason === "overdue_daily_cap"
            ? "follow-up overdue 48h+ and previous mailbox at its daily cap"
            : "previous mailbox unavailable — paused, deactivated or removed",
      },
    });
  }

  // Follow-ups thread under the first email in the conversation.
  const thread = step.reply_to_thread && stepNumber > 1
    ? await loadThreadAnchor(supabase, campaign.id, entry.contact_id)
    : null;

  const vars = contactVars(contact, {
    step: String(stepNumber),
    campaign: campaign.name,
  });

  // Seeded on the recipient + step so spintax picks one variant and keeps it:
  // a retry or a threaded follow-up must not quietly rewrite what was sent.
  const spinSeed = `${contact.email}#${stepNumber}`;

  const subject = thread?.subject
    ? ensureReplyPrefix(thread.subject)
    : renderTemplate(step.subject_template, vars, `${spinSeed}#subject`);

  const outcome = await sendEmail(supabase, {
    workspaceId: campaign.workspace_id,
    mailboxId: mailbox.id,
    contactId: contact.id,
    campaignId: campaign.id,
    stepNumber,
    toEmail: contact.email,
    toName: [contact.first_name, contact.last_name].filter(Boolean).join(" ") || null,
    subject,
    body: renderTemplate(step.body_template, vars, `${spinSeed}#body`),
    kind: "campaign",
    inReplyTo: thread?.messageId ?? null,
    references: thread?.messageId ? [thread.messageId] : undefined,
    threadId: entry.thread_id ?? thread?.threadId ?? null,
    postalAddress: input.postalAddress,
    tracking: input.tracking,
  });

  if (outcome.ok) {
    // Write the send back into the pool before the loop picks again, or this
    // mailbox stays eligible for the rest of the batch and takes every contact.
    recordSend(mailbox);
    const tier = input.tiers.get(mailbox.id);
    if (tier) {
      if (stepNumber === 1) tier.newSentToday += 1;
      else tier.followupsSentToday += 1;
    }

    const nextStep = steps.find(
      (candidate) => candidate.step_number === stepNumber + 1,
    );

    await supabase
      .from("campaign_contacts")
      .update({
        current_step: stepNumber,
        status: nextStep ? "active" : "completed",
        mailbox_id: mailbox.id,
        thread_id: entry.thread_id ?? outcome.threadId,
        last_sent_at: new Date().toISOString(),
        next_send_at: nextStep
          ? nextSendAt({
              from: new Date(),
              delayDays: nextStep.delay_days,
              window,
            }).toISOString()
          : null,
        locked_until: null,
        last_error: null,
        // Reset the attempt counter on every successful send. The claim RPC
        // increments `attempts` on *every* claim (not every failure), and this
        // was never cleared — so across a few steps a contact accumulated
        // enough attempts that the next transient hiccup flipped it to "failed"
        // and it silently dropped out of the follow-up queue forever. Counting
        // attempts since the last success is what we actually want.
        attempts: 0,
      })
      .eq("id", entry.id);

    await supabase
      .from("contacts")
      .update({ pipeline_stage: "contacted" })
      .eq("id", contact.id)
      .eq("pipeline_stage", "new");

    return "sent";
  }

  // --- The send was refused or failed. ---
  return handleSendFailure(supabase, campaign, entry, outcome.code, outcome.reason);
}

/**
 * Sends one enrolled contact's current step immediately, ignoring the window
 * (spec §4.2 "Send now"). Reuses the exact same per-contact path as the batch —
 * suppression, daily cap and the closing block all still apply — so this can
 * never send something the scheduled run would refuse; it only skips the wait.
 * The caller is responsible for reactivating a failed/paused enrolment first.
 */
export async function sendCampaignContactNow(
  supabase: SupabaseClient,
  params: { workspaceId: string; campaignContactId: string },
): Promise<{ ok: boolean; outcome?: ContactOutcome; error?: string }> {
  const { data: ccRow } = await supabase
    .from("campaign_contacts")
    .select("*")
    .eq("id", params.campaignContactId)
    .eq("workspace_id", params.workspaceId)
    .maybeSingle();
  if (!ccRow) return { ok: false, error: "Enrolment not found." };
  const entry = ccRow as CampaignContact;

  const { data: campaignRow } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", entry.campaign_id)
    .eq("workspace_id", params.workspaceId)
    .maybeSingle();
  if (!campaignRow) return { ok: false, error: "Campaign not found." };
  const campaign = campaignRow as Campaign;

  const steps = await loadSteps(supabase, campaign.id);
  if (steps.length === 0) return { ok: false, error: "Campaign has no sequence steps." };
  const pool = await loadMailboxes(supabase, campaign);
  if (pool.mailboxes.length === 0) {
    return { ok: false, error: "No active mailbox to send from." };
  }
  const { postalAddress, tracking } = await fetchSendingConfig(
    supabase,
    campaign.workspace_id,
  );

  const { data: claimed } = await supabase.rpc("campaign_contact_claim", {
    contact_row: entry.id,
    lock_seconds: 300,
  });
  if (claimed !== true) {
    return { ok: false, error: "This contact is already sending — try again shortly." };
  }

  const outcome = await processCampaignContact(supabase, {
    campaign,
    entry,
    steps,
    mailboxes: pool.mailboxes,
    tiers: pool.tiers,
    window: resolveWindow(campaign.settings),
    postalAddress,
    tracking,
  });

  return { ok: outcome === "sent" || outcome === "completed", outcome };
}

async function handleSendFailure(
  supabase: SupabaseClient,
  campaign: Campaign,
  entry: CampaignContact,
  code: string,
  reason: string,
): Promise<ContactOutcome> {
  // Terminal for this contact: they are on the suppression list.
  if (code === "suppressed" || code === "disposable" || code === "invalid_syntax") {
    await supabase
      .from("campaign_contacts")
      .update({
        status: "unsubscribed",
        next_send_at: null,
        locked_until: null,
        paused_reason: reason,
        last_error: reason,
      })
      .eq("id", entry.id);
    return "stopped";
  }

  if (code === "bounced") {
    await supabase
      .from("campaign_contacts")
      .update({
        status: "bounced",
        next_send_at: null,
        locked_until: null,
        paused_reason: reason,
        last_error: reason,
      })
      .eq("id", entry.id);
    return "stopped";
  }

  // Configuration problem — pause the whole campaign rather than burn through
  // every contact failing the same way.
  if (code === "missing_postal_address") {
    await supabase
      .from("campaigns")
      .update({ status: "paused" })
      .eq("id", campaign.id);
    await supabase
      .from("campaign_contacts")
      .update({ locked_until: null, last_error: reason })
      .eq("id", entry.id);

    await logActivity(supabase, {
      workspaceId: campaign.workspace_id,
      action: "campaign.paused",
      entityType: "campaign",
      entityId: campaign.id,
      meta: { reason },
    });
    return "stopped";
  }

  // Transient: mailbox full or resting. Retry on a later tick.
  if (code === "daily_limit_reached" || code === "mailbox_inactive") {
    await supabase
      .from("campaign_contacts")
      .update({ locked_until: null })
      .eq("id", entry.id);
    return "skipped";
  }

  const attempts = entry.attempts + 1;
  await supabase
    .from("campaign_contacts")
    .update({
      locked_until: null,
      last_error: reason,
      ...(attempts >= MAX_ATTEMPTS
        ? { status: "failed", next_send_at: null }
        : {}),
    })
    .eq("id", entry.id);

  return attempts >= MAX_ATTEMPTS ? "failed" : "skipped";
}

async function loadSteps(
  supabase: SupabaseClient,
  campaignId: string,
): Promise<SequenceStep[]> {
  const { data } = await supabase
    .from("sequence_steps")
    .select("*")
    .eq("campaign_id", campaignId)
    .order("step_number", { ascending: true });
  return (data ?? []) as SequenceStep[];
}

interface SentTierRow {
  mailbox_id: string | null;
  is_warmup: boolean | null;
  step_number: number | null;
  kind: string | null;
}

interface PoolTierData {
  warmupByMailbox: Map<
    string,
    { enabled: boolean; currentDailyVolume: number; targetDailyVolume: number }
  >;
  sentByMailbox: Map<string, SentTierRow[]>;
}

/** Per-tick cache of pool tier data, keyed by workspace. */
type PoolTierCache = Map<string, PoolTierData>;

/**
 * Warmup settings + today's sent rows for every active mailbox in a
 * workspace, fetched once per tick and shared by all campaign pools.
 * Pools only ever read their own mailboxes' entries, so sharing the
 * workspace-wide superset changes nothing a pool can observe — it just
 * stops the same rows crossing the wire once per campaign.
 */
async function loadPoolTierData(
  supabase: SupabaseClient,
  workspaceId: string,
  cache: PoolTierCache,
): Promise<PoolTierData> {
  const hit = cache.get(workspaceId);
  if (hit) return hit;

  const { data: idRows } = await supabase
    .from("mailboxes")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("is_active", true);
  const ids = ((idRows ?? []) as { id: string }[]).map((row) => row.id);

  const warmupByMailbox: PoolTierData["warmupByMailbox"] = new Map();
  const sentByMailbox: PoolTierData["sentByMailbox"] = new Map();
  if (ids.length > 0) {
    const { data: warmupRows } = await supabase
      .from("warmup_settings")
      .select("mailbox_id, enabled, current_daily_volume, target_daily_volume")
      .in("mailbox_id", ids);
    for (const row of (warmupRows ?? []) as {
      mailbox_id: string;
      enabled: boolean;
      current_daily_volume: number;
      target_daily_volume: number;
    }[]) {
      warmupByMailbox.set(row.mailbox_id, {
        enabled: row.enabled,
        currentDailyVolume: row.current_daily_volume,
        targetDailyVolume: row.target_daily_volume,
      });
    }

    // Project only meta.kind instead of shipping every full meta blob
    // (egress guard 2026-12-16 — same warmup test, ~80% fewer bytes).
    const { data: sentRows } = await supabase
      .from("messages")
      .select("mailbox_id, is_warmup, step_number, kind:meta->>kind")
      .eq("workspace_id", workspaceId)
      .eq("direction", "outbound")
      .eq("status", "sent")
      .gte("sent_at", startOfWorkspaceDay().toISOString())
      .in("mailbox_id", ids);
    for (const row of (sentRows ?? []) as SentTierRow[]) {
      if (!row.mailbox_id) continue;
      const list = sentByMailbox.get(row.mailbox_id) ?? [];
      list.push(row);
      sentByMailbox.set(row.mailbox_id, list);
    }
  }

  const data: PoolTierData = { warmupByMailbox, sentByMailbox };
  cache.set(workspaceId, data);
  return data;
}

async function loadMailboxes(
  supabase: SupabaseClient,
  campaign: Campaign,
  tierCache: PoolTierCache = new Map(),
): Promise<MailboxPool> {
  let query = supabase
    .from("mailboxes")
    .select(
      "id, email, daily_limit, sent_today, sent_today_date, min_gap_seconds, max_gap_seconds, last_send_at, last_warmup_at, is_active, health_status",
    )
    .eq("workspace_id", campaign.workspace_id)
    .eq("is_active", true)
    .neq("health_status", "paused");

  // An empty mailbox_ids list means "use every active mailbox".
  const ids = Array.isArray(campaign.mailbox_ids) ? campaign.mailbox_ids : [];
  if (ids.length > 0) query = query.in("id", ids);

  const { data } = await query;
  const mailboxes = (data ?? []) as RotationMailbox[];
  if (mailboxes.length === 0) return { mailboxes, tiers: new Map() };

  // Hold real sending to what warmup has actually reached. Rotation already
  // works off daily_limit, so folding the allowance into that field keeps the
  // capacity and rest rules in one place instead of two. Warmup settings and
  // today's sent rows come from the per-tick workspace cache (see
  // loadPoolTierData) — identical rows, fetched once instead of per campaign.
  const { warmupByMailbox, sentByMailbox } = await loadPoolTierData(
    supabase,
    campaign.workspace_id,
    tierCache,
  );

  // Sends so far today (Pakistan day), per mailbox, split warmup /
  // step-1 / follow-up — needed for the outreach/warmup split and the
  // first-touch reserve below. A send counts as warmup when either the
  // is_warmup flag or the recorded kind says so (the flag is a
  // best-effort follow-up write; the kind is written at insert).
  const tiers = new Map<string, MailboxTierCounts>();
  const warmupSentByMailbox = new Map<string, number>();
  for (const mailbox of mailboxes) {
    for (const row of sentByMailbox.get(mailbox.id) ?? []) {
      const isWarmup = row.is_warmup === true || row.kind === "warmup";
      if (isWarmup) {
        warmupSentByMailbox.set(
          mailbox.id,
          (warmupSentByMailbox.get(mailbox.id) ?? 0) + 1,
        );
        continue;
      }
      const tier =
        tiers.get(mailbox.id) ??
        ({ newSentToday: 0, followupsSentToday: 0, outreachCap: 0 } satisfies MailboxTierCounts);
      if (row.step_number === 1) tier.newSentToday += 1;
      else if ((row.step_number ?? 0) >= 2) tier.followupsSentToday += 1;
      tiers.set(mailbox.id, tier);
    }
  }

  const today = workspaceDay();
  const now = new Date();
  const adjusted = mailboxes.map((mailbox) => {
    const warmup = warmupByMailbox.get(mailbox.id) ?? null;
    const allowance = sendingAllowance(
      mailbox.daily_limit,
      warmup,
      mailbox.health_status,
    );
    const sentTodayTotal =
      mailbox.sent_today_date === today ? mailbox.sent_today : 0;
    const tier =
      tiers.get(mailbox.id) ??
      ({ newSentToday: 0, followupsSentToday: 0, outreachCap: 0 } satisfies MailboxTierCounts);
    const outreachSentToday = tier.newSentToday + tier.followupsSentToday;
    // Split the shared daily limit (owner decision 2026-10-21: 15 outreach
    // + 5 warmup of the 20/day total): reserve the warmup slots warmup
    // can still reach today, interleaved with outreach through the day;
    // slots warmup cannot reach convert to outreach so the limit
    // completes (warmupReserveSlots).
    const effective = effectiveOutreachLimit({
      dailyLimit: allowance,
      sentTodayTotal,
      outreachSentToday,
      warmupEnabled: warmup?.enabled ?? false,
      warmupTargetDailyVolume: warmup?.targetDailyVolume ?? 0,
      warmupSentToday: warmupSentByMailbox.get(mailbox.id) ?? 0,
      lastSharedSendAt: lastSharedSendAt(mailbox),
      minGapSeconds: mailbox.min_gap_seconds,
      now,
    });
    tier.outreachCap = outreachSentToday + Math.max(0, effective - sentTodayTotal);
    tiers.set(mailbox.id, tier);
    return { ...mailbox, daily_limit: effective };
  });

  return { mailboxes: adjusted, tiers };
}

interface ThreadAnchor {
  messageId: string | null;
  threadId: string | null;
  subject: string | null;
}

/** The first email we sent this contact in this campaign. */
async function loadThreadAnchor(
  supabase: SupabaseClient,
  campaignId: string,
  contactId: string,
): Promise<ThreadAnchor | null> {
  const { data } = await supabase
    .from("messages")
    .select("message_id, thread_id, subject")
    .eq("campaign_id", campaignId)
    .eq("contact_id", contactId)
    .eq("direction", "outbound")
    .eq("status", "sent")
    .order("sent_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  const row = data as {
    message_id: string | null;
    thread_id: string | null;
    subject: string | null;
  };
  return {
    messageId: row.message_id,
    threadId: row.thread_id,
    subject: row.subject,
  };
}

export function ensureReplyPrefix(subject: string): string {
  return /^re:\s/i.test(subject) ? subject : `Re: ${subject}`;
}


