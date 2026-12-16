import type { SupabaseClient } from "@supabase/supabase-js";

import type { DealWithPrices } from "@/types/db";

/**
 * Shared deal loading + filtering, used by the deals table, the exports, and the
 * external API so all three always agree on what a filter means.
 *
 * Niche and price filters are applied in memory: Postgres can filter a parent by
 * a child row, but not while still returning every child, and a rate card is
 * useless with its other niches stripped out.
 */

export interface DealFilters {
  status?: string;
  domain?: string;
  niche?: string;
  minPrice?: number;
  maxPrice?: number;
  maxTat?: number;
  minDr?: number;
  /** Only deals closed on this mailbox. */
  mailboxId?: string;
  limit?: number;
}

/**
 * `conversations(mailbox_id)` comes along for the ride.
 *
 * Which of the seven addresses a publisher was won on is not recorded on the
 * deal — but the conversation the deal was logged from knows, and a deal
 * without one falls back to the last thing we sent that contact. Reading it
 * here rather than adding a column means no migration, and no second source of
 * truth to drift.
 */
const SELECT = "*, deal_prices(*), conversations(mailbox_id)";

/**
 * The most deals one load will ever return (owner decision 2026-12-16).
 *
 * This used to default to 1,000, so the deals page, the exports and the API
 * all silently stopped at the 1,000 most recently updated deals while the
 * database kept accepting new ones — 229 deals were already invisible. The
 * cap is now 80,000, reached by paging: PostgREST answers at most 1,000 rows
 * per request whatever `.limit()` asks for, so a single big limit would still
 * come back clipped. Pages of 1,000 are walked until the cap, a short page,
 * or enough price-filter matches say stop.
 */
export const DEALS_MAX_LIMIT = 80_000;

const PAGE_SIZE = 1_000;

/** How many deals a load may return: the caller's limit, clamped to the cap. */
export function resolveDealLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEALS_MAX_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 0), DEALS_MAX_LIMIT);
}

export async function loadDeals(
  supabase: SupabaseClient,
  workspaceId: string,
  filters: DealFilters = {},
): Promise<DealWithPrices[]> {
  const cap = resolveDealLimit(filters.limit);
  if (cap === 0) return [];

  const hasPriceFilters =
    Boolean(filters.niche) ||
    filters.minPrice !== undefined ||
    filters.maxPrice !== undefined;

  const collected: DealWithPrices[] = [];
  let matched = 0;

  for (let from = 0; from < DEALS_MAX_LIMIT; from += PAGE_SIZE) {
    let query = supabase
      .from("deals")
      .select(SELECT)
      .eq("workspace_id", workspaceId)
      // `id` breaks ties so offset paging cannot skip or repeat a row whose
      // updated_at matches its neighbour's.
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);

    if (filters.status) query = query.eq("status", filters.status);
    if (filters.domain) query = query.ilike("domain", `%${filters.domain}%`);
    if (filters.maxTat !== undefined) query = query.lte("tat_days", filters.maxTat);
    if (filters.minDr !== undefined) query = query.gte("dr", filters.minDr);

    const { data, error } = await query;
    if (error) break;

    const rows = (data ?? []) as unknown as DealWithPrices[];
    collected.push(...rows);
    if (hasPriceFilters) {
      matched += rows.filter((deal) => matchesPriceFilters(deal, filters)).length;
      if (matched >= cap) break;
    } else if (collected.length >= cap) {
      break;
    }
    if (rows.length < PAGE_SIZE) break;
  }

  // Price filters run after the database filters and after paging, so a
  // niche search finds matches anywhere in the 80,000 instead of only inside
  // the first page the old 1,000-row limit happened to return.
  return collected
    .filter((deal) => matchesPriceFilters(deal, filters))
    .slice(0, cap);
}

export interface DealSummaryRow {
  id: string;
  status: string;
  currency: string;
  deal_prices: { niche: string; price: number }[] | null;
}

/**
 * The light deal rows the reports page totals up, paged to the same 80,000
 * cap. A bare `.limit(5000)` here was clipped to 1,000 by PostgREST anyway,
 * so report values quietly stopped counting deals past the first thousand.
 */
export async function loadDealSummaries(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<DealSummaryRow[]> {
  const collected: DealSummaryRow[] = [];

  for (let from = 0; from < DEALS_MAX_LIMIT; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("deals")
      .select("id, status, currency, deal_prices(niche, price)")
      .eq("workspace_id", workspaceId)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (error) break;

    const rows = (data ?? []) as unknown as DealSummaryRow[];
    collected.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }

  return collected;
}

export function matchesPriceFilters(
  deal: DealWithPrices,
  filters: DealFilters,
): boolean {
  const { niche, minPrice, maxPrice } = filters;
  if (!niche && minPrice === undefined && maxPrice === undefined) return true;

  const prices = deal.deal_prices ?? [];
  const relevant = niche
    ? prices.filter((price) =>
        price.niche.toLowerCase().includes(niche.toLowerCase()),
      )
    : prices;

  if (relevant.length === 0) return false;

  return relevant.some((price) => {
    const value = Number(price.price);
    if (minPrice !== undefined && value < minPrice) return false;
    if (maxPrice !== undefined && value > maxPrice) return false;
    return true;
  });
}

export function parseDealFilters(params: URLSearchParams): DealFilters {
  const number = (key: string): number | undefined => {
    const raw = params.get(key);
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };

  return {
    status: params.get("status") || undefined,
    domain: params.get("domain") || undefined,
    niche: params.get("niche") || undefined,
    minPrice: number("min_price"),
    maxPrice: number("max_price"),
    maxTat: number("max_tat"),
    minDr: number("min_dr"),
    mailboxId: params.get("mailbox") || undefined,
    limit: number("limit"),
  };
}

/**
 * Applies the mailbox filter.
 *
 * Separate from `loadDeals` on purpose: which mailbox a deal belongs to is not
 * a column on `deals`, so it cannot be a `where` clause — it is resolved from
 * the conversation, and for hand-entered deals from the message history. Doing
 * it here means the resolution runs once and both the filtering and the column
 * on screen read the same answer.
 */
export function filterByMailbox(
  deals: DealWithPrices[],
  mailboxByDeal: Map<string, string>,
  mailboxId: string | undefined,
): DealWithPrices[] {
  if (!mailboxId) return deals;
  if (mailboxId === "none") {
    return deals.filter((deal) => !mailboxByDeal.has(deal.id));
  }
  return deals.filter((deal) => mailboxByDeal.get(deal.id) === mailboxId);
}

/**
 * Which mailbox each deal was closed on.
 *
 * Two sources, in order of confidence: the conversation the deal was logged
 * from, and — for a deal typed in by hand, which has no conversation — the last
 * message actually exchanged with that contact. The second is a fair answer to
 * the question being asked ("which of my addresses is this publisher talking
 * to?") and is much better than a dash.
 */
export async function dealMailboxMap(
  supabase: SupabaseClient,
  deals: DealWithPrices[],
): Promise<Map<string, string>> {
  const byDeal = new Map<string, string>();
  const unresolved: string[] = [];

  for (const deal of deals) {
    const mailboxId = conversationMailboxId(deal);
    if (mailboxId) byDeal.set(deal.id, mailboxId);
    else if (deal.contact_id) unresolved.push(deal.contact_id);
  }

  if (unresolved.length > 0) {
    const byContact = new Map<string, string>();

    // Chunked and paged: one `.in()` over every unresolved contact with a
    // 5,000-row limit stopped resolving mailboxes once deals passed ~1,000,
    // and a single IN list of tens of thousands of ids would not survive the
    // request URL anyway. Each chunk pages newest-first and stops as soon as
    // every contact in it has an answer.
    const unique = [...new Set(unresolved)];
    const IN_CHUNK = 200;
    for (let start = 0; start < unique.length; start += IN_CHUNK) {
      const chunk = unique.slice(start, start + IN_CHUNK);
      const remaining = new Set(chunk);

      for (let from = 0; remaining.size > 0; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("messages")
          .select("id, contact_id, mailbox_id, created_at")
          .in("contact_id", chunk)
          .not("mailbox_id", "is", null)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, from + PAGE_SIZE - 1);
        if (error) break;

        const rows = (data ?? []) as {
          contact_id: string | null;
          mailbox_id: string | null;
        }[];
        for (const row of rows) {
          // Ordered newest first, so the first one seen for a contact wins.
          if (row.contact_id && row.mailbox_id && remaining.has(row.contact_id)) {
            byContact.set(row.contact_id, row.mailbox_id);
            remaining.delete(row.contact_id);
          }
        }
        if (rows.length < PAGE_SIZE) break;
      }
    }

    for (const deal of deals) {
      if (byDeal.has(deal.id) || !deal.contact_id) continue;
      const mailboxId = byContact.get(deal.contact_id);
      if (mailboxId) byDeal.set(deal.id, mailboxId);
    }
  }

  return byDeal;
}

/**
 * PostgREST returns an embedded to-one relation as an object, but as an array
 * when it cannot prove the relationship is unique. Both shapes appear here
 * depending on how the query is written, so both are read.
 */
function conversationMailboxId(deal: DealWithPrices): string | null {
  const embedded = (deal as DealWithPrices & {
    conversations?: { mailbox_id: string | null } | { mailbox_id: string | null }[] | null;
  }).conversations;

  if (!embedded) return null;
  const row = Array.isArray(embedded) ? embedded[0] : embedded;
  return row?.mailbox_id ?? null;
}

/** contact_id -> email, for exports and the API. */
export async function contactEmailMap(
  supabase: SupabaseClient,
  deals: DealWithPrices[],
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      deals
        .map((deal) => deal.contact_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (ids.length === 0) return new Map();

  // Chunked: a single `.in()` over every deal's contact is clipped at 1,000
  // rows by PostgREST (and eventually by URL length), which blanked the
  // contact column for deals past the first thousand.
  const emails = new Map<string, string>();
  const IN_CHUNK = 500;
  for (let start = 0; start < ids.length; start += IN_CHUNK) {
    const { data, error } = await supabase
      .from("contacts")
      .select("id, email")
      .in("id", ids.slice(start, start + IN_CHUNK));
    if (error) break;
    for (const row of (data ?? []) as { id: string; email: string }[]) {
      emails.set(row.id, row.email);
    }
  }
  return emails;
}
