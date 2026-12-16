/**
 * Warmup planning maths. Pure functions — the ramp and peer-selection rules are
 * the parts most worth pinning down in tests, since getting them wrong means
 * either a volume spike (which providers punish) or a warmup that never grows.
 */
import { startOfWorkspaceDay } from "@/lib/datetime";

export interface RampInput {
  current: number;
  target: number;
  increment: number;
}

/** One step of the ramp, never overshooting the target. */
export function nextVolume({ current, target, increment }: RampInput): number {
  if (current >= target) return target;
  return Math.min(target, current + Math.max(0, increment));
}

/** The ramp advances at most once per calendar day. */
export function shouldRampToday(
  lastRampedOn: string | null,
  today: string,
): boolean {
  return lastRampedOn !== today;
}

/**
 * A mailbox that has been paused for poor health must not resume at the volume
 * it reached before — that is exactly the spike providers look for. Coming back
 * restarts from a small floor.
 */
export function resumeVolume(current: number, floor = 5): number {
  return Math.min(current, floor);
}

export function quotaRemaining(dailyVolume: number, sentToday: number): number {
  return Math.max(0, dailyVolume - sentToday);
}

/**
 * Dynamic warmup pacing: spread the day's warmup target across the 23-hour
 * send window (owner decision 2026-10-03).
 *
 * gap = 23h / target_daily_volume, with a ±10% jitter margin. The target ramps
 * up and down per mailbox, so the gap is recomputed from each mailbox's
 * current target on every tick — never a fixed number. Examples:
 * target 10 → 125–152 min; target 20 → 62–76 min; target 5 → 248–304 min.
 */
export const WARMUP_WINDOW_SECONDS = 23 * 3600;

export function warmupGapForTarget(targetDailyVolume: number): {
  minSeconds: number;
  maxSeconds: number;
} {
  const target = Math.max(1, Math.floor(targetDailyVolume));
  const avg = WARMUP_WINDOW_SECONDS / target;
  return {
    minSeconds: Math.floor(avg * 0.9),
    maxSeconds: Math.ceil(avg * 1.1),
  };
}

export interface WarmupState {
  enabled: boolean;
  currentDailyVolume: number;
  targetDailyVolume: number;
}

/**
 * How many campaign emails a mailbox may actually send today.
 *
 * Warmup ramping its own peer volume is only half the job. Without this, a
 * mailbox three days into a 40-day ramp would still send whatever
 * `daily_limit` said — which is the volume spike warmup exists to avoid. While
 * the ramp is climbing, real sending is held to the volume already reached.
 *
 * A mailbox with warmup switched off keeps its configured limit untouched:
 * turning warmup off is an explicit choice, and silently overriding the limit
 * would be worse than honouring it.
 */
export function sendingAllowance(
  dailyLimit: number,
  warmup: WarmupState | null,
  healthStatus?: string,
): number {
  if (!warmup || !warmup.enabled) return dailyLimit;

  // A fully healthy mailbox is allowed its whole daily limit for outreach, so it
  // can actually reach its daily target rather than being held to the warmup
  // ramp for the first couple of weeks. Its own send gap still paces it across
  // the day, so this raises the ceiling without ever bursting. A mailbox in
  // `warning` keeps the ramp cap — pushing a struggling box to full volume is
  // exactly how it tips over — and recovers on warmup alone.
  if (healthStatus === "healthy") return dailyLimit;

  const warmed = Math.max(0, warmup.currentDailyVolume);
  const stillRamping = warmed < warmup.targetDailyVolume;

  return stillRamping ? Math.min(dailyLimit, warmed) : dailyLimit;
}

/**
 * The outreach/warmup split of the shared daily limit (owner decision
 * 2026-10-21: 15 outreach + 5 warmup per mailbox per day, 20 in total).
 *
 * `daily_limit` is a single shared counter — warmup spends it too — so on
 * its own it cannot keep the split: whichever engine runs first could eat
 * the whole 20. This folds the split into the synthetic `daily_limit` the
 * campaign rotation already works off: reserve the warmup goal's slots
 * for warmup, and let outreach use only what is left.
 *
 * Returns the limit value to hand to rotation, i.e. the value for which
 * `limit - sentTodayTotal` equals the outreach slots genuinely left:
 * min(outreach cap left, total cap left).
 */
export function effectiveOutreachLimit(input: {
  /** Total shared cap for the day (after any warmup-ramp allowance). */
  dailyLimit: number;
  /** Every send so far today, warmup included (the shared counter). */
  sentTodayTotal: number;
  /** Outreach sends so far today (shared counter minus warmup sends). */
  outreachSentToday: number;
  warmupEnabled: boolean;
  /** Slots reserved for warmup — the warmup goal for the day. */
  warmupTargetDailyVolume: number;
  /** Warmup sends so far today. Defaults to sentTodayTotal - outreachSentToday. */
  warmupSentToday?: number;
  /** Later of last_send_at / last_warmup_at — the shared send clock. */
  lastSharedSendAt?: string | null;
  /** The mailbox's minimum inter-send gap; slots are spaced by it. */
  minGapSeconds?: number;
  now?: Date;
}): number {
  const total = Math.max(0, Math.floor(input.dailyLimit));
  const sentTotal = Math.max(0, Math.floor(input.sentTodayTotal));
  const outreachSent = Math.max(0, Math.floor(input.outreachSentToday));
  const warmupSent = Math.max(
    0,
    Math.floor(input.warmupSentToday ?? sentTotal - outreachSent),
  );
  const reserve = input.warmupEnabled
    ? warmupReserveSlots({
        warmupTargetDailyVolume: input.warmupTargetDailyVolume,
        warmupSentToday: warmupSent,
        lastSharedSendAt: input.lastSharedSendAt ?? null,
        minGapSeconds: input.minGapSeconds ?? 3600,
        now: input.now ?? new Date(),
      })
    : 0;
  const outreachCap = Math.max(0, total - warmupSent - reserve);
  const outreachLeft = Math.max(0, outreachCap - outreachSent);
  const totalLeft = Math.max(0, total - sentTotal);
  return sentTotal + Math.min(outreachLeft, totalLeft);
}

/**
 * How many of today's remaining shared slots stay reserved for warmup.
 *
 * Warmup sends interleaved with outreach through the day (owner,
 * 2026-12-16) — never bunched at the end — so the reserve is not a
 * clock-time release. It holds exactly the slots warmup still needs
 * *and can still reach*: as the Pakistan day runs out, slots warmup
 * cannot physically use (not enough gap-spaced moments left before
 * midnight) stop being reserved and convert to outreach, so the daily
 * limit completes instead of dying at 17/20 because warmup only
 * managed 2 of its 5. While enough slots remain, the full remaining
 * warmup goal is reserved and warmup keeps claiming its share of the
 * day's slots as they come.
 *
 * Mirrored in `mailbox_reserve_send` (migration 0033) so the database
 * guard and the engine agree slot for slot.
 */
export function warmupReserveSlots(input: {
  warmupTargetDailyVolume: number;
  warmupSentToday: number;
  lastSharedSendAt: string | null;
  minGapSeconds: number;
  now: Date;
}): number {
  const needed = Math.max(
    0,
    Math.floor(input.warmupTargetDailyVolume) -
      Math.max(0, Math.floor(input.warmupSentToday)),
  );
  if (needed === 0) return 0;
  return Math.min(needed, sharedSlotsRemainingToday(input));
}

/**
 * Gap-spaced send moments left in this Pakistan day, counting the next
 * slot the shared clock allows. The day ends at Pakistan midnight; a
 * slot must start before then. Uses the minimum gap (the mailbox may
 * rest longer, never shorter), so this is the most sends that could
 * still fit — the conservative count for reserving warmup's share.
 */
export function sharedSlotsRemainingToday(input: {
  lastSharedSendAt: string | null;
  minGapSeconds: number;
  now: Date;
}): number {
  // Floored at 1 hour, matching the database reserve floor (0028/0033).
  const gapMs = Math.max(3600, Math.floor(input.minGapSeconds)) * 1000;
  const dayEndMs = startOfWorkspaceDay(input.now).getTime() + 86_400_000;
  const lastMs = input.lastSharedSendAt
    ? Date.parse(input.lastSharedSendAt)
    : NaN;
  const nextSlotMs = Number.isFinite(lastMs)
    ? Math.max(input.now.getTime(), lastMs + gapMs)
    : input.now.getTime();
  if (nextSlotMs >= dayEndMs) return 0;
  return 1 + Math.floor((dayEndMs - 1 - nextSlotMs) / gapMs);
}

export interface PeerCandidate {
  id: string;
  email: string;
  /** When this mailbox last received warmup mail; nulls sort first. */
  lastReceivedAt: string | null;
}

/**
 * Picks who to warm up with: the peer that has gone longest without receiving
 * anything, chosen from the least-recently-used half of the pool so the pattern
 * is not perfectly predictable.
 */
export function pickPeer(
  pool: PeerCandidate[],
  excludeId: string,
  random: () => number = Math.random,
): PeerCandidate | null {
  const candidates = pool.filter((peer) => peer.id !== excludeId);
  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    const aTime = a.lastReceivedAt ? Date.parse(a.lastReceivedAt) : 0;
    const bTime = b.lastReceivedAt ? Date.parse(b.lastReceivedAt) : 0;
    return aTime - bTime;
  });

  const half = Math.max(1, Math.ceil(sorted.length / 2));
  return sorted[Math.floor(random() * half)] ?? sorted[0] ?? null;
}

/** Whether a received warmup message should be replied to. */
export function shouldReply(replyRate: number, random: () => number = Math.random): boolean {
  return random() < Math.min(1, Math.max(0, replyRate));
}

/**
 * Warmup needs at least two mailboxes to form a loop. More is better — a larger
 * pool means less repetition between the same pair, which reads more naturally.
 */
/**
 * Multi-turn warmup threads.
 *
 * A mailbox whose entire history is isolated one-reply exchanges does not look
 * like a mailbox anyone uses. Real correspondence has some back-and-forth. But
 * doing it on every thread is its own tell, and it burns daily volume fast —
 * every extra turn is another send against the same cap.
 *
 * So roughly one thread in two becomes a conversation of two to four replies;
 * the rest stay single-reply. The choice is derived from the root message id
 * rather than a coin flip, so a thread's fate is stable no matter how many
 * ticks it takes to play out — a random draw per tick would make the same
 * thread continue or stop depending on when it was looked at.
 *
 * This was one in four, with conversations of two or three replies. Half the
 * threads and up to four replies is a deliberate move towards a mailbox whose
 * history looks like it belongs to somebody: an account whose entire record is
 * send-and-single-reply is the pattern a provider can spot without reading a
 * word. It costs volume rather than adding it — every extra turn is another
 * send against the same daily cap — so it trades new threads for deeper ones,
 * which is the right way round.
 */
export const CONVERSATION_IN_EVERY = 2;

function hashOf(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

export function isConversationThread(
  rootMessageId: string | null,
  everyN: number = CONVERSATION_IN_EVERY,
): boolean {
  if (!rootMessageId || everyN <= 1) return Boolean(rootMessageId);
  return hashOf(rootMessageId) % everyN === 0;
}

/**
 * Total messages a conversation thread should reach, counting the original.
 * Three or four — that is two or three replies on top.
 *
 * Bounded by how much is actually written, not by taste: each topic in the
 * corpus supplies three turns of replies, each answering the turn above it. A
 * longer thread would have to reuse a turn, and two messages from the same
 * small pool in one conversation is how a thread ends up half-repeating itself
 * — worse than a thread that simply ends.
 */
export function conversationLength(rootMessageId: string): number {
  return 3 + (hashOf(rootMessageId) % 2);
}

/**
 * Whether a received warmup message should be replied to, given where it sits
 * in its thread. `depth` is how many messages already exist in the thread.
 *
 * Depth 1 — the original — is always eligible; that is the ordinary single
 * reply, still subject to reply_rate. Beyond that, only conversation threads
 * continue, and only until they reach their target length.
 */
export function shouldContinueThread(
  depth: number,
  rootMessageId: string | null,
  everyN: number = CONVERSATION_IN_EVERY,
): boolean {
  if (depth < 1) return false;
  if (depth === 1) return true;
  if (!rootMessageId || !isConversationThread(rootMessageId, everyN)) return false;
  return depth < conversationLength(rootMessageId);
}

export const MIN_POOL_SIZE = 2;

export function poolIsViable(size: number): boolean {
  return size >= MIN_POOL_SIZE;
}
