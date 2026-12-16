/**
 * Send priority — which due contact goes first when quota is scarce.
 *
 * Spec §2: when a new campaign is launched while older campaigns still have
 * follow-ups due, the follow-ups must win the available quota. A big new
 * campaign must never starve either the follow-ups or the other campaigns.
 *
 * Pure functions so the ordering is covered by the smoke tests — getting it
 * wrong is invisible in a type check and only shows up as first-touch mail
 * going out while a week-old follow-up waits.
 */

export interface Prioritizable {
  id: string;
  campaign_id: string;
  /** 0 = never sent (next send is step 1); >=1 = mid-sequence (next is a follow-up). */
  current_step: number;
  next_send_at: string | null;
}

/**
 * The quota tier a due contact belongs to; a lower number sends first.
 *
 * `current_step` is how many steps have already gone out, so the email about
 * to send is step `current_step + 1`. A contact at step >= 1 is being followed
 * up (the next send is step >= 2) and outranks a first-touch (current_step 0,
 * next send is step 1).
 */
export function sendTier(currentStep: number): 1 | 2 {
  return currentStep >= 1 ? 1 : 2;
}

function dueTime(row: Prioritizable): number {
  // A missing next_send_at sorts oldest (0) — it is due now or overdue.
  return row.next_send_at ? Date.parse(row.next_send_at) : 0;
}

/**
 * First-touch reserve — the floor under new outreach.
 *
 * Follow-ups outrank first touches (tier 1 before tier 2), which is
 * right until the follow-up backlog alone exceeds a day's quota: then
 * first touches starve indefinitely and the pipeline quietly stops
 * growing (owner report 2026-12-16: mailboxes sending follow-ups only,
 * no new email). The reserve fixes that without inverting the priority:
 * each mailbox keeps `step1Reserve` of its daily outreach slots for
 * step-1 sends. A follow-up may spend into the reserve only when no due
 * step-1 work exists that this mailbox could serve — the reserve is a
 * floor under new sends, never idle capacity.
 */
export const STEP1_RESERVE = 5;

/** Reserve for a mailbox whose whole outreach cap is small. */
export function step1ReserveFor(outreachCap: number): number {
  const cap = Math.max(0, Math.floor(outreachCap));
  if (cap === 0) return 0;
  return Math.min(STEP1_RESERVE, Math.max(1, Math.floor(cap / 3)));
}

/**
 * May a follow-up send from this mailbox right now?
 *
 * `followupsSentToday` counts step >= 2 sends only. Once follow-ups
 * have spent everything except the reserve, further follow-ups wait —
 * unless no step-1 send is waiting that this mailbox could take, in
 * which case holding the slots would waste the day's limit.
 */
export function followupMaySend(input: {
  followupsSentToday: number;
  /** The mailbox's outreach cap for today (after the warmup split). */
  outreachCap: number;
  /** A due step-1 contact exists whose campaign pool includes this mailbox. */
  step1Servable: boolean;
}): boolean {
  const cap = Math.max(0, Math.floor(input.outreachCap));
  if (cap === 0) return false;
  if (!input.step1Servable) return true;
  const followupAllowance = cap - step1ReserveFor(cap);
  return Math.max(0, Math.floor(input.followupsSentToday)) < followupAllowance;
}

/**
 * Orders due contacts so follow-ups consume quota before new first-touch
 * sends, and so no single campaign starves the others within a tier.
 *
 * 1. Tier first: every follow-up (step >= 2) is placed ahead of every step-1.
 * 2. Within a tier, round-robin across campaigns. Each campaign's contacts are
 *    queued oldest-due first, then one is taken from each campaign in turn. A
 *    campaign that just enrolled 100 new contacts therefore cannot monopolise
 *    a tick — every campaign with work due gets a slot each pass.
 * 3. Campaigns lead each round in the order of their oldest waiting contact,
 *    so the campaign that has waited longest is served first.
 *
 * Stable and deterministic: no clock, no randomness. Ties (same tier, same
 * campaign, same due time) keep their input order.
 */
export function orderByPriority<T extends Prioritizable>(rows: T[]): T[] {
  const ordered: T[] = [];

  for (const tier of [1, 2] as const) {
    const inTier = rows.filter((row) => sendTier(row.current_step) === tier);
    if (inTier.length === 0) continue;

    // Group by campaign, each group oldest-due first.
    const byCampaign = new Map<string, T[]>();
    for (const row of inTier) {
      const list = byCampaign.get(row.campaign_id);
      if (list) list.push(row);
      else byCampaign.set(row.campaign_id, [row]);
    }
    for (const list of byCampaign.values()) {
      list.sort((a, b) => dueTime(a) - dueTime(b));
    }

    // Visit campaigns in the order of their oldest waiting contact. Each group
    // came from the Map above, so it is guaranteed non-empty — hence the `!`.
    let queues = [...byCampaign.values()].sort(
      (a, b) => dueTime(a[0]!) - dueTime(b[0]!),
    );

    // One contact from each campaign per round, until every queue is empty.
    while (queues.length > 0) {
      const next: T[][] = [];
      for (const queue of queues) {
        const item = queue.shift();
        if (item) ordered.push(item);
        if (queue.length > 0) next.push(queue);
      }
      queues = next;
    }
  }

  return ordered;
}
