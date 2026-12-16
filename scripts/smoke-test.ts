/**
 * Pure-logic smoke tests — no network, no database.
 * Run with: npm run smoke
 *
 * Covers the pieces that are easy to get subtly wrong: robots.txt matching,
 * contact extraction from messy HTML, validation verdicts, and crypto round-trips.
 */

import assert from "node:assert/strict";

import {
  describeExclusions,
  mergeSummaries,
  summariseByCampaign,
} from "../src/campaigns/exclusions";
import {
  DEFAULT_TRACKING_MODE,
  describeTracking,
  readTracking,
  recordEvent,
  resolveTrackingMode,
  rollUpTracking,
} from "../src/mail/tracking-summary";
import {
  clickThroughUrl,
  decodeClickTarget,
  openPixelHtml,
  rewriteLinks,
  verifyClick,
  verifyOpen,
} from "../src/mail/tracking";
import {
  pairColumns as pairImportColumns,
  separateCombined,
} from "../src/lib/import-parse";
import { summariseEngagement } from "../src/mail/tracking-summary";
import { TODAY as TODAY_KEY, countsFor as countsForKey } from "../src/mailboxes/volume";
import {
  buildPool,
  isWarmupByPool,
  messageIsWarmup,
  recipientsOf,
  parseRetention,
  resolveRetention,
  retentionCutoff,
  isPastRetention,
  shouldDeleteMessage,
  batchIsSane,
  isPastGrace,
  readDeletionSettings,
  MAX_DELETE_BATCH,
} from "../src/warmup/deletion";

import {
  isEligible,
  mailboxForContact,
  pickMailbox,
  recordSend,
  remainingCapacity,
  type RotationMailbox,
} from "../src/campaigns/rotation";
import { copyName } from "../src/campaigns/duplicate";
import {
  followupMaySend,
  orderByPriority,
  sendTier,
  step1ReserveFor,
} from "../src/campaigns/priority";
import {
  classifyMailbox,
  summariseMonitor,
  type MailboxMonitorRow,
} from "../src/reports/monitor";
import { blockerReason, type BlockerInput } from "../src/campaigns/blockers";
import { cleanupStatuses, isCleanable } from "../src/campaigns/cleanup";
import { parseArchiveView } from "../src/lib/contact-archive";
import { workspaceDay } from "../src/lib/datetime";
import {
  crawlableUrl,
  isBlockedHost,
  isRetriableStatus,
  parseRetryAfter,
  resolveRespectRobots,
  retryDelayMs,
} from "../src/scraper/safety";
import { normalizeLinkUrl, parseBacklink, sameTarget } from "../src/deals/backlink";
import {
  buildVerdicts,
  parseDomainList,
  type AvailabilityHit,
} from "../src/lib/availability";
import { expandLeadQueries } from "../src/leads/footprints";
import {
  expandFootprints,
  expandNiche,
  interpolate,
  FOOTPRINT_TEMPLATES,
  KEYWORD_TOKEN,
} from "../src/discovery/footprints";
import {
  getGeoParams,
  geoOptions,
  isCountryCode,
  WORLDWIDE,
} from "../src/discovery/geo";
import { isNoiseDomain, isNoiseUrl } from "../src/discovery/platformNoise";
import { scoreOpportunity } from "../src/discovery/score/opportunity";
import {
  emptySuppression,
  isDomainSuppressed,
  isEmailSuppressed,
  type SuppressionSets,
} from "../src/discovery/suppression";
import { parseSitemap, recentFromSitemap } from "../src/discovery/crawl/sitemap";
import { parseFeed, recentFromFeed } from "../src/discovery/crawl/rss";
import { detectGuestPost } from "../src/discovery/crawl/guestDetect";
import {
  destinationFromResolved,
  pickDestinationLink,
} from "../src/discovery/crawl/bioLink";
import { freshnessScore, inferTopic } from "../src/discovery/score/freshness";
import { pickBestEmail } from "../src/discovery/enrich/pickEmail";
import { normalizePhone } from "../src/discovery/enrich/phone";
import { authorEligibility, phoneComplianceFlags } from "../src/discovery/compliance";
import { toCsv } from "../src/lib/csv";
import { canStartAnother } from "../src/mail/poll";
import {
  decideInbound,
  isLinkedToOutreach,
  referencedMessageIds,
} from "../src/mail/prefilter";
import {
  HEADER_FIELDS,
  parseHeaderBlock,
  type InboundHeader,
} from "../src/mail/providers/types";
import {
  canonicalNiche,
  countFound,
  parseQuote,
  stripQuotedReply,
} from "../src/deals/parse-quote";
import {
  autoCaptureEnabled,
  buildCaptureNote,
  mergeNote,
  planCapture,
} from "../src/deals/auto-capture";
import {
  isWithinSendWindow,
  mailboxIsRested,
  nextSendAt,
  nextWindowOpening,
  resolveWindow,
} from "../src/campaigns/schedule";
import {
  buildExportGrid,
  gridToCsv,
  gridToTsv,
  nicheColumns,
  toApiShape,
} from "../src/deals/export";
import {
  DEALS_MAX_LIMIT,
  filterByMailbox,
  matchesPriceFilters,
  parseDealFilters,
  resolveDealLimit,
} from "../src/deals/query";
import {
  INBOX_MAX_THREADS,
  parseInboxFilter,
  resolveInboxPage,
} from "../src/mail/inbox-threads";
import { rate, scoreMailbox, type HealthSignals } from "../src/health/score";
import {
  buildDailySeries,
  buildFunnel,
  buildSeries,
  bucketSeries,
  densifyDaily,
  summariseByNiche,
  totals,
} from "../src/reports/metrics";
import { decliningMailboxes, healthTrend } from "../src/health/trend";
import type { DealWithPrices } from "../src/types/db";
import { encryptSecret, decryptSecret, safeEqual } from "../src/lib/crypto";
import {
  REPLY_TAILS,
  WARMUP_TOPICS,
  corpusSize,
  topicForSubject,
  warmupMessage,
  warmupReply,
} from "../src/warmup/content";
import {
  effectiveOutreachLimit,
  sharedSlotsRemainingToday,
  warmupReserveSlots,
  nextVolume,
  pickPeer,
  poolIsViable,
  quotaRemaining,
  conversationLength,
  isConversationThread,
  resumeVolume,
  sendingAllowance,
  shouldContinueThread,
  shouldRampToday,
  shouldReply,
  WARMUP_WINDOW_SECONDS,
  warmupGapForTarget,
} from "../src/warmup/plan";
import { isValidWarmupToken, newWarmupToken } from "../src/warmup/token";
import { domainFromUrl, isRoleAccount, normalizeUrl, splitName } from "../src/lib/email";
import { addressRank, duplicateDomains, planDomainDedupe } from "../src/lib/domain-dedupe";
import { pairColumns, parseContactImport } from "../src/lib/import-parse";
import {
  classifyInbound,
  parseBounceBody,
  WARMUP_HEADER,
} from "../src/mail/inbound-classify";
import {
  contactVars,
  expandSpintax,
  hasSpintax,
  renderTemplate,
  templateVariables,
  textToHtml,
} from "../src/mail/template";
import {
  buildFooterHtml,
  buildFooterText,
  unsubscribeHeaders,
  unsubscribeUrl,
  verifyUnsubscribeParams,
} from "../src/mail/unsubscribe";
import { extractFromHtml, isJunkEmail } from "../src/scraper/extract";
import { isAllowed, parseRobots } from "../src/scraper/robots";
import { isDisposableDomain } from "../src/validation/disposable";
import {
  deriveVerdict,
  isSendableStatus,
  isUndeliverableStatus,
  type Signals,
} from "../src/validation/verify-engine";
import { editDistance, suggestDomain } from "../src/validation/typos";
import { isGibberishLocalPart, isKnownTrapDomain } from "../src/validation/spamtrap";
import { isFreeEmailDomain } from "../src/validation/free-providers";
import {
  MAX_REPORT_MAILBOX_WINDOW,
  MAX_VOLUME_WINDOW,
  REPORT_MAILBOX_WINDOWS,
  countsFor,
  summariseVolume,
  perDay,
  type SentRow,
  type VolumeWindow,
  type WindowCounts,
} from "../src/mailboxes/volume";
import {
  SOCIAL_KEYS,
  buildSignature,
  parseSocialKeys,
  renderSocialRowHtml,
  renderSocialRowText,
  signatureCarriesAddress,
} from "../src/mail/signature";
import {
  parseReportBucket,
  parseReportRange,
  resolveReportRange,
} from "../src/reports/ranges";
import { runPurgeScenarios } from "./purge-scenarios";

// Set before any test runs; env values are read lazily inside the functions.
process.env.APP_ENCRYPTION_KEY ??= "0".repeat(64);

let passed = 0;
let failed = 0;

/**
 * The paragraphs of a generated message, with the greeting and sign-off
 * stripped. Those two come from shared pools; everything between them has to
 * belong to the message's own topic.
 */
function bodyLines(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !GENERIC_LINES.has(line));
}

const GENERIC_LINES = new Set([
  "Hi,",
  "Hi there,",
  "Morning,",
  "Afternoon,",
  "Hello,",
  "Quick one,",
  "Thanks,",
  "Cheers,",
  "Best,",
  "Thanks again,",
  "Speak soon,",
]);

/** A repeatable pseudo-random source, so a corpus test is not flaky. */
function seededDraw(seed: number): () => number {
  let state = (seed + 1) * 2654435761;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(`      ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function atest(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL  ${name}`);
    console.error(`      ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}

console.log("\nrobots.txt");

test("disallows a blocked path for the wildcard agent", () => {
  const policy = parseRobots(`User-agent: *\nDisallow: /private/\nAllow: /private/public/`);
  assert.equal(isAllowed(policy, "/private/secrets"), false);
  assert.equal(isAllowed(policy, "/private/public/page"), true);
  assert.equal(isAllowed(policy, "/about"), true);
});

test("a bare 'Disallow:' blocks nothing", () => {
  const policy = parseRobots("User-agent: *\nDisallow:");
  assert.equal(isAllowed(policy, "/anything"), true);
});

test("Disallow: / blocks the whole site", () => {
  const policy = parseRobots("User-agent: *\nDisallow: /");
  assert.equal(isAllowed(policy, "/"), false);
  assert.equal(isAllowed(policy, "/contact"), false);
});

test("missing robots.txt defaults to allow", () => {
  assert.equal(isAllowed({ groups: [], absent: true }, "/anything"), true);
});

test("wildcard patterns are honoured", () => {
  const policy = parseRobots("User-agent: *\nDisallow: /*.pdf$");
  assert.equal(isAllowed(policy, "/files/report.pdf"), false);
  assert.equal(isAllowed(policy, "/files/report.html"), true);
});

console.log("\nextraction");

test("pulls mailto addresses with names", () => {
  const html = `<html><body>
    <a href="mailto:jane.doe@publisher.com">Jane Doe</a>
  </body></html>`;
  const result = extractFromHtml(html, "https://publisher.com/contact");
  assert.equal(result.emails.length, 1);
  assert.equal(result.emails[0]!.email, "jane.doe@publisher.com");
  assert.equal(result.emails[0]!.firstName, "Jane");
  assert.equal(result.emails[0]!.lastName, "Doe");
});

test("finds plain-text and obfuscated addresses", () => {
  const html = `<html><body>
    <p>Write to editor@publisher.com</p>
    <p>Or press [at] publisher [dot] com</p>
  </body></html>`;
  const result = extractFromHtml(html, "https://publisher.com/");
  const found = result.emails.map((e) => e.email).sort();
  assert.deepEqual(found, ["editor@publisher.com", "press@publisher.com"]);
});

test("ignores script bodies and asset filenames", () => {
  const html = `<html><body>
    <script>var t="sentry_key@sentry.io"; var img="logo@2x.png";</script>
    <p>real@publisher.com</p>
  </body></html>`;
  const result = extractFromHtml(html, "https://publisher.com/");
  assert.deepEqual(result.emails.map((e) => e.email), ["real@publisher.com"]);
});

test("queues contact-ish internal links only", () => {
  const html = `<html><body>
    <a href="/write-for-us">Write for us</a>
    <a href="/blog/post-1">A post</a>
    <a href="https://other.com/contact">Elsewhere</a>
  </body></html>`;
  const result = extractFromHtml(html, "https://publisher.com/");
  assert.deepEqual(result.candidateLinks, ["https://publisher.com/write-for-us"]);
});

test("captures title, description, phone and socials", () => {
  const html = `<html><head>
      <title>Publisher</title>
      <meta name="description" content="We publish things." />
    </head><body>
      <a href="tel:+441234567890">Call</a>
      <a href="https://twitter.com/publisher">Twitter</a>
    </body></html>`;
  const result = extractFromHtml(html, "https://publisher.com/");
  assert.equal(result.title, "Publisher");
  assert.equal(result.description, "We publish things.");
  assert.equal(result.phones[0], "+441234567890");
  assert.equal(result.social.twitter, "https://twitter.com/publisher");
});

test("junk filter rejects assets and placeholder domains", () => {
  assert.equal(isJunkEmail("logo@2x.png"), true);
  assert.equal(isJunkEmail("someone@example.com"), true);
  assert.equal(isJunkEmail("hello@realsite.io"), false);
});

console.log("\nvalidation helpers");

test("disposable domains are caught", () => {
  assert.equal(isDisposableDomain("someone@mailinator.com"), true);
  assert.equal(isDisposableDomain("someone@realsite.io"), false);
});

test("role accounts are recognised", () => {
  assert.equal(isRoleAccount("editor@site.com"), true);
  assert.equal(isRoleAccount("info2@site.com"), true);
  assert.equal(isRoleAccount("jane.doe@site.com"), false);
});

console.log("\nurl + name helpers");

test("normalises bare domains and strips fragments", () => {
  assert.equal(normalizeUrl("example.com"), "https://example.com/");
  assert.equal(normalizeUrl("https://example.com/x#y"), "https://example.com/x");
  assert.equal(domainFromUrl("https://www.Example.com/path"), "example.com");
});

test("splits names", () => {
  assert.deepEqual(splitName("Jane Van Doe"), { first: "Jane", last: "Van Doe" });
  assert.deepEqual(splitName(null), { first: null, last: null });
});

console.log("\ncrypto");

test("encrypt/decrypt round-trips", () => {
  const secret = "app-password-1234";
  const sealed = encryptSecret(secret);
  assert.notEqual(sealed, secret);
  assert.equal(decryptSecret(sealed), secret);
});

test("tampered ciphertext fails to decrypt", () => {
  const sealed = encryptSecret("secret");
  const parts = sealed.split(".");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decryptSecret(parts.join(".")));
});

test("safeEqual compares correctly", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});

console.log("\ninbound classification");

test("warmup header keeps mail out of the inbox", () => {
  const result = classifyInbound({
    fromEmail: "peer@mine.com",
    subject: "Re: quick note",
    text: "sure thing",
    headers: { [WARMUP_HEADER]: "signed-token" },
  });
  assert.equal(result.kind, "warmup");
});

test("mail from one of my own mailboxes is internal", () => {
  const result = classifyInbound({
    fromEmail: "second@mine.com",
    subject: "Re: catching up",
    text: "yes",
    headers: {},
    ownMailboxes: new Set(["second@mine.com", "third@mine.com"]),
  });
  assert.equal(result.kind, "warmup");
});

test("mailer-daemon is a bounce, with the failed address extracted", () => {
  const dsn = [
    "Final-Recipient: rfc822; missing@publisher.com",
    "Action: failed",
    "Status: 5.1.1",
    "Diagnostic-Code: smtp; 550 5.1.1 User unknown",
  ].join("\n");
  const result = classifyInbound({
    fromEmail: "mailer-daemon@googlemail.com",
    subject: "Delivery Status Notification (Failure)",
    text: dsn,
    headers: {},
  });
  assert.equal(result.kind, "bounce");
  assert.equal(result.bouncedRecipient, "missing@publisher.com");
  assert.equal(result.bounceType, "hard");
});

test("a temporary failure is soft, so it is not suppressed", () => {
  const { type } = parseBounceBody(
    "Final-Recipient: rfc822; busy@publisher.com\nStatus: 4.2.2\n",
  );
  assert.equal(type, "soft");
});

test("wording-only bounces are still detected as hard", () => {
  const { type, recipient } = parseBounceBody(
    "Your message to <gone@publisher.com> could not be delivered: mailbox does not exist",
  );
  assert.equal(type, "hard");
  assert.equal(recipient, "gone@publisher.com");
});

test("out-of-office is an auto-reply, not a real reply", () => {
  const result = classifyInbound({
    fromEmail: "editor@publisher.com",
    subject: "Automatic reply: Quick question",
    text: "I am away until Monday.",
    headers: { "auto-submitted": "auto-replied" },
  });
  assert.equal(result.kind, "auto_reply");
});

test("a genuine reply classifies as a reply", () => {
  const result = classifyInbound({
    fromEmail: "editor@publisher.com",
    subject: "Re: Quick question about publisher.com",
    text: "Sure — our rate is $150 for a general niche post.",
    headers: {},
    ownMailboxes: new Set(["me@mine.com"]),
  });
  assert.equal(result.kind, "reply");
});

console.log("\ntemplating");

test("renders variables and falls back", () => {
  const vars = contactVars({
    email: "editor@publisher.com",
    first_name: null,
    last_name: null,
    website: "https://publisher.com",
    domain: "publisher.com",
    phone: null,
  });
  assert.equal(
    renderTemplate("Hi {{first_name|there}}, about {{domain}}", vars),
    "Hi there, about publisher.com",
  );
});

test("a missing variable never leaks the raw token", () => {
  const output = renderTemplate("Hello {{nickname}}!", {});
  assert.equal(output, "Hello !");
  assert.ok(!output.includes("{{"));
});

test("spintax picks one option and leaves no braces behind", () => {
  const out = expandSpintax("{Hi|Hello|Hey} there", () => 0);
  assert.equal(out, "Hi there");
  assert.ok(!hasSpintax(out));
  const last = expandSpintax("{a|b|c}", () => 0.99);
  assert.equal(last, "c");
});

test("spintax nests, innermost first", () => {
  // Both randoms 0 → always the first option at every level.
  assert.equal(expandSpintax("{{x|y} z|w}", () => 0), "x z");
});

test("spintax leaves {{variables}} alone", () => {
  // No pipe inside the single braces of a variable, so the spin regex skips it.
  assert.equal(
    renderTemplate("{Hi|Hello} {{first_name|there}}", { first_name: "Sam" }, "seed-1"),
    // Deterministic for this seed; whichever greeting it is, the variable resolved.
    renderTemplate("{Hi|Hello} {{first_name|there}}", { first_name: "Sam" }, "seed-1"),
  );
  const rendered = renderTemplate("{Hi|Hello} {{first_name|there}}", {}, "seed-1");
  assert.ok(!rendered.includes("{"));
  assert.ok(rendered.endsWith("there"));
});

test("a seed makes the spun variant stable for a recipient", () => {
  const template = "{A|B|C|D|E} {{domain}}";
  const vars = { domain: "x.com" };
  const first = renderTemplate(template, vars, "sam@x.com#body");
  const again = renderTemplate(template, vars, "sam@x.com#body");
  assert.equal(first, again);
});

test("lists referenced variables", () => {
  assert.deepEqual(
    templateVariables("{{first_name|there}} at {{domain}}").sort(),
    ["domain", "first_name"],
  );
});

console.log("\nunsubscribe links");

test("round-trips a signed unsubscribe token", () => {
  const workspaceId = "11111111-1111-1111-1111-111111111111";
  const url = new URL(unsubscribeUrl(workspaceId, "Editor@Publisher.com"));
  const token = verifyUnsubscribeParams(url.searchParams);
  assert.ok(token);
  assert.equal(token.workspaceId, workspaceId);
  assert.equal(token.email, "editor@publisher.com");
});

test("a tampered address is rejected", () => {
  const workspaceId = "11111111-1111-1111-1111-111111111111";
  const url = new URL(unsubscribeUrl(workspaceId, "editor@publisher.com"));
  url.searchParams.set(
    "e",
    Buffer.from("someone-else@publisher.com").toString("base64url"),
  );
  assert.equal(verifyUnsubscribeParams(url.searchParams), null);
});

test("one-click headers opt into RFC 8058", () => {
  const headers = unsubscribeHeaders("ws", "editor@publisher.com");
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(headers["List-Unsubscribe"]!, /^<https?:\/\/.+>$/);
});

test("the CAN-SPAM footer carries the address and the opt-out", () => {
  const footer = buildFooterText({
    workspaceId: "ws",
    recipientEmail: "editor@publisher.com",
    postalAddress: "Acme Ltd, 1 Example St, London",
  });
  assert.ok(footer.includes("Acme Ltd, 1 Example St, London"));
  assert.ok(footer.includes("/api/unsubscribe?"));
});

console.log("\nsend windows");

const WEEKDAY_9_TO_5 = resolveWindow({
  send_window_start: 9,
  send_window_end: 17,
  send_days: [1, 2, 3, 4, 5],
  timezone: "UTC",
});

test("inside the window on a Tuesday morning", () => {
  // 2026-08-18 is a Tuesday.
  assert.equal(
    isWithinSendWindow(new Date("2026-08-18T10:00:00Z"), WEEKDAY_9_TO_5),
    true,
  );
});

test("outside the window at night and at weekends", () => {
  assert.equal(
    isWithinSendWindow(new Date("2026-08-18T03:00:00Z"), WEEKDAY_9_TO_5),
    false,
  );
  // 2026-08-16 is a Sunday.
  assert.equal(
    isWithinSendWindow(new Date("2026-08-16T10:00:00Z"), WEEKDAY_9_TO_5),
    false,
  );
});

test("the window follows the configured timezone", () => {
  const tokyo = resolveWindow({
    send_window_start: 9,
    send_window_end: 17,
    send_days: [1, 2, 3, 4, 5],
    timezone: "Asia/Tokyo",
  });
  // 01:00 UTC Tuesday is 10:00 Tuesday in Tokyo.
  assert.equal(isWithinSendWindow(new Date("2026-08-18T01:00:00Z"), tokyo), true);
  // 10:00 UTC is 19:00 in Tokyo — after hours.
  assert.equal(isWithinSendWindow(new Date("2026-08-18T10:00:00Z"), tokyo), false);
});

test("a weekend send is pushed to Monday morning", () => {
  const opening = nextWindowOpening(
    new Date("2026-08-16T12:00:00Z"),
    WEEKDAY_9_TO_5,
  );
  assert.equal(isWithinSendWindow(opening, WEEKDAY_9_TO_5), true);
  assert.equal(opening.getUTCDay(), 1);
  assert.equal(opening.getUTCHours(), 9);
});

test("an inverted window falls back instead of never sending", () => {
  const broken = resolveWindow({ send_window_start: 18, send_window_end: 9 });
  assert.ok(broken.endHour > broken.startHour);
  // And the fallback is a window that actually opens.
  assert.equal(
    isWithinSendWindow(new Date("2026-08-18T10:00:00Z"), broken),
    true,
  );
});

test("an empty day list falls back to weekdays", () => {
  assert.deepEqual(resolveWindow({ send_days: [] }).days, [1, 2, 3, 4, 5]);
});

test("follow-ups land the right number of days later, inside the window", () => {
  const when = nextSendAt({
    from: new Date("2026-08-18T10:00:00Z"),
    delayDays: 3,
    window: WEEKDAY_9_TO_5,
    random: () => 0.5,
  });
  assert.ok(when.getTime() > new Date("2026-08-21T00:00:00Z").getTime());
  assert.equal(isWithinSendWindow(when, WEEKDAY_9_TO_5), true);
});

test("two contacts on the same step do not fire at the same instant", () => {
  const from = new Date("2026-08-18T09:00:00Z");
  const a = nextSendAt({ from, delayDays: 0, window: WEEKDAY_9_TO_5, random: () => 0.1 });
  const b = nextSendAt({ from, delayDays: 0, window: WEEKDAY_9_TO_5, random: () => 0.9 });
  assert.notEqual(a.getTime(), b.getTime());
});

test("a mailbox must rest between sends", () => {
  const now = new Date("2026-08-18T10:00:00Z");
  const justSent = new Date(now.getTime() - 10_000).toISOString();
  const longAgo = new Date(now.getTime() - 600_000).toISOString();
  assert.equal(mailboxIsRested(justSent, 90, 300, now, () => 0.5), false);
  assert.equal(mailboxIsRested(longAgo, 90, 300, now, () => 0.5), true);
  assert.equal(mailboxIsRested(null, 90, 300, now, () => 0.5), true);
});

console.log("\nmailbox rotation");

const NOW = new Date("2026-08-18T10:00:00Z");
const TODAY = NOW.toISOString().slice(0, 10);

function mailbox(overrides: Partial<RotationMailbox> & { id: string }): RotationMailbox {
  return {
    email: `${overrides.id}@mine.com`,
    daily_limit: 50,
    sent_today: 0,
    sent_today_date: TODAY,
    min_gap_seconds: 90,
    max_gap_seconds: 300,
    last_send_at: null,
    is_active: true,
    health_status: "healthy",
    ...overrides,
  };
}

test("a mailbox at its daily limit is skipped", () => {
  const full = mailbox({ id: "a", sent_today: 50, daily_limit: 50 });
  assert.equal(isEligible(full, { now: NOW }), false);
});

test("yesterday's count does not block today", () => {
  const stale = mailbox({
    id: "a",
    sent_today: 50,
    sent_today_date: "2026-08-17",
  });
  assert.equal(isEligible(stale, { now: NOW }), true);
});

test("inactive and health-paused mailboxes never send", () => {
  assert.equal(isEligible(mailbox({ id: "a", is_active: false }), { now: NOW }), false);
  assert.equal(
    isEligible(mailbox({ id: "b", health_status: "paused" }), { now: NOW }),
    false,
  );
  // A warning is not a stop — it still sends while you investigate.
  assert.equal(
    isEligible(mailbox({ id: "c", health_status: "warning" }), { now: NOW }),
    true,
  );
});

test("shared send slot: a recent warmup rests outreach, and vice versa", () => {
  // Owner decision 2026-10-21: minimum 1-hour gap between ANY two sends.
  // The mailbox() helper uses 90-300s gaps, so use explicit 1-hour gaps:
  // a warmup 30 minutes ago must block outreach now...
  const warmed = mailbox({
    id: "a",
    min_gap_seconds: 3600,
    max_gap_seconds: 3600,
    last_send_at: "2026-08-18T06:00:00Z",
    last_warmup_at: "2026-08-18T09:30:00Z",
  });
  assert.equal(isEligible(warmed, { now: NOW }), false);
  // ...and an outreach send 30 minutes ago must be what recordSend stamps
  // onto BOTH clocks, so the warmup engine rests on it too.
  const sent = mailbox({ id: "b", min_gap_seconds: 3600, max_gap_seconds: 3600 });
  recordSend(sent, NOW);
  assert.equal(sent.last_warmup_at, NOW.toISOString());
  assert.equal(sent.last_send_at, NOW.toISOString());
  // Two hours after the last send of any kind, the mailbox is free again.
  const rested = mailbox({
    id: "c",
    min_gap_seconds: 3600,
    max_gap_seconds: 3600,
    last_send_at: "2026-08-18T06:00:00Z",
    last_warmup_at: "2026-08-18T08:00:00Z",
  });
  assert.equal(isEligible(rested, { now: NOW }), true);
});

test("outreach/warmup split reserves the warmup slots", () => {
  // 20/day total, warmup goal 5 -> outreach cap 15 (owner 2026-10-21).
  // Midday Pakistan time, last send an hour ago: plenty of gap-spaced
  // slots remain, so the full warmup goal stays reserved.
  const base = {
    dailyLimit: 20,
    warmupEnabled: true,
    warmupTargetDailyVolume: 5,
    lastSharedSendAt: "2026-12-16T06:00:00Z",
    minGapSeconds: 3600,
    now: new Date("2026-12-16T07:00:00Z"),
  };
  // Nothing sent: synthetic limit 15 (rotation: 15 - 0 = 15 slots left).
  assert.equal(
    effectiveOutreachLimit({ ...base, sentTodayTotal: 0, outreachSentToday: 0 }),
    15,
  );
  // 5 warmup + 2 outreach sent: 13 outreach slots left -> limit 7 + 13 = 20.
  assert.equal(
    effectiveOutreachLimit({ ...base, sentTodayTotal: 7, outreachSentToday: 2 }),
    20,
  );
  // 15 outreach already out: no outreach left even though total is not hit.
  assert.equal(
    effectiveOutreachLimit({ ...base, sentTodayTotal: 17, outreachSentToday: 15 }),
    17,
  );
  // Warmup off: outreach may use the whole shared limit.
  assert.equal(
    effectiveOutreachLimit({
      dailyLimit: 20,
      warmupEnabled: false,
      warmupTargetDailyVolume: 5,
      sentTodayTotal: 3,
      outreachSentToday: 3,
    }),
    20,
  );
});

test("warmup slots warmup cannot reach convert to outreach late in the day", () => {
  // 22:30 PKT (17:30Z), warmup managed 2 of 5, last send 21:30 PKT.
  // Slots left: 22:30 and 23:30 PKT — 2, not the 3 warmup still needs.
  // Reserve holds 2 (warmup keeps its reachable share, interleaved),
  // outreach cap rises to 16 so the day can still total 20.
  const late = {
    dailyLimit: 20,
    warmupEnabled: true,
    warmupTargetDailyVolume: 5,
    warmupSentToday: 2,
    lastSharedSendAt: "2026-12-16T16:30:00Z",
    minGapSeconds: 3600,
    now: new Date("2026-12-16T17:30:00Z"),
  };
  assert.equal(sharedSlotsRemainingToday(late), 2);
  assert.equal(warmupReserveSlots(late), 2);
  // 14 outreach + 2 warmup sent: cap 16 -> 2 outreach left -> limit 18.
  assert.equal(
    effectiveOutreachLimit({ ...late, sentTodayTotal: 16, outreachSentToday: 14 }),
    18,
  );
  // Midday with the same counts the full remaining goal stays reserved.
  const midday = { ...late, now: new Date("2026-12-16T07:00:00Z"), lastSharedSendAt: "2026-12-16T06:00:00Z" };
  assert.equal(warmupReserveSlots(midday), 3);
});

test("first-touch reserve keeps follow-ups from starving new sends", () => {
  assert.equal(step1ReserveFor(15), 5);
  assert.equal(step1ReserveFor(6), 2);
  assert.equal(step1ReserveFor(0), 0);
  // Cap 15, reserve 5: follow-ups may spend 10 while step-1 work waits.
  assert.equal(
    followupMaySend({ followupsSentToday: 9, outreachCap: 15, step1Servable: true }),
    true,
  );
  assert.equal(
    followupMaySend({ followupsSentToday: 10, outreachCap: 15, step1Servable: true }),
    false,
  );
  // No step-1 work servable: the reserve never idles capacity.
  assert.equal(
    followupMaySend({ followupsSentToday: 14, outreachCap: 15, step1Servable: false }),
    true,
  );
});

test("mailbox monitor classifies completion states", () => {
  const base: MailboxMonitorRow = {
    mailboxId: "m1",
    email: "a@example.com",
    isActive: true,
    healthStatus: "healthy",
    dailyLimit: 20,
    warmupEnabled: true,
    warmupTarget: 5,
    todayNew: 2,
    todayFollowup: 8,
    todayWarmup: 3,
    todayTotal: 13,
    repliesToday: 1,
    repliesYesterday: 2,
    replies7d: 9,
    repliesAvg7PerDay: 1.3,
    replyRate7dPct: 8.6,
    lastReplyAt: "2026-12-16T05:30:00Z",
    yesterdayTotal: 20,
    avg7PerDay: 19.4,
    daysAtLimit7d: 6,
    backlogDue: 0,
    backlogOldestDue: null,
    activeCampaigns: 3,
    reputationScore: 100,
    bounceRate: 0,
    lastSendAt: null,
    lastWarmupAt: null,
    lastError: null,
  };
  const noon = new Date("2026-12-16T07:00:00Z"); // 12:00 PKT
  assert.equal(classifyMailbox(base, noon).label, "On track");
  assert.equal(
    classifyMailbox({ ...base, isActive: false }, noon).label,
    "Paused",
  );
  assert.equal(
    classifyMailbox({ ...base, dailyLimit: 5, todayTotal: 5 }, noon).label,
    "Warmup-only",
  );
  assert.equal(
    classifyMailbox({ ...base, activeCampaigns: 0 }, noon).label,
    "No campaign",
  );
  assert.equal(
    classifyMailbox({ ...base, todayTotal: 20 }, noon).label,
    "At limit",
  );
  assert.equal(
    classifyMailbox(
      { ...base, todayTotal: 4, backlogDue: 40, backlogOldestDue: "2026-12-10T00:00:00Z" },
      noon,
    ).label,
    "Behind",
  );
  // Replies received per mailbox roll up into the monitor summary.
  const summary = summariseMonitor([
    base,
    { ...base, mailboxId: "m2", email: "b@example.com", repliesToday: 3, repliesYesterday: 0 },
  ]);
  assert.equal(summary.repliesToday, 4);
  assert.equal(summary.repliesYesterday, 2);
});

test("rotation spreads load across every connected mailbox", () => {
  const pool = [
    mailbox({ id: "a", sent_today: 40 }),
    mailbox({ id: "b", sent_today: 5 }),
    mailbox({ id: "c", sent_today: 20 }),
    mailbox({ id: "d", sent_today: 12 }),
  ];
  assert.equal(pickMailbox(pool, { now: NOW })?.id, "b");
});

test("ties break towards the mailbox idle longest", () => {
  const pool = [
    mailbox({ id: "a", last_send_at: "2026-08-18T09:50:00Z" }),
    mailbox({ id: "b", last_send_at: "2026-08-18T08:00:00Z" }),
  ];
  assert.equal(pickMailbox(pool, { now: NOW, ignoreRest: true })?.id, "b");
});

test("a contact keeps its original mailbox for follow-ups", () => {
  const pool = [mailbox({ id: "a" }), mailbox({ id: "b" })];
  assert.equal(mailboxForContact("b", pool, { now: NOW }).mailbox?.id, "b");
});

test("when the assigned mailbox is full we wait rather than switch sender", () => {
  const pool = [
    mailbox({ id: "a" }),
    mailbox({ id: "b", sent_today: 50, daily_limit: 50 }),
  ];
  const result = mailboxForContact("b", pool, { now: NOW });
  assert.equal(result.mailbox, null);
  assert.equal(result.waiting, true);
});

test("no eligible mailbox returns null instead of overshooting a limit", () => {
  const pool = [mailbox({ id: "a", sent_today: 50, daily_limit: 50 })];
  assert.equal(pickMailbox(pool, { now: NOW }), null);
});

console.log("\nwarmup planning");

test("the ramp climbs by the increment and stops at the target", () => {
  assert.equal(nextVolume({ current: 5, target: 40, increment: 2 }), 7);
  assert.equal(nextVolume({ current: 39, target: 40, increment: 5 }), 40);
  assert.equal(nextVolume({ current: 40, target: 40, increment: 5 }), 40);
});

test("the ramp advances at most once a day", () => {
  assert.equal(shouldRampToday("2026-08-16", "2026-08-16"), false);
  assert.equal(shouldRampToday("2026-08-15", "2026-08-16"), true);
  assert.equal(shouldRampToday(null, "2026-08-16"), true);
});

test("recovering from a pause restarts low instead of spiking", () => {
  assert.equal(resumeVolume(38), 5);
  assert.equal(resumeVolume(3), 3);
});

test("warmup needs at least two mailboxes to form a loop", () => {
  assert.equal(poolIsViable(1), false);
  assert.equal(poolIsViable(2), true);
  assert.equal(poolIsViable(9), true);
});

test("a peer is picked from those least recently written to", () => {
  const pool = [
    { id: "a", email: "a@mine.com", lastReceivedAt: "2026-08-16T10:00:00Z" },
    { id: "b", email: "b@mine.com", lastReceivedAt: "2026-08-10T10:00:00Z" },
    { id: "c", email: "c@mine.com", lastReceivedAt: null },
    { id: "d", email: "d@mine.com", lastReceivedAt: "2026-08-15T10:00:00Z" },
  ];
  // Never itself, and drawn from the stalest half.
  const chosen = pickPeer(pool, "a", () => 0);
  assert.equal(chosen?.id, "c");
  assert.notEqual(pickPeer(pool, "a", () => 0.99)?.id, "a");
});

test("a single-mailbox pool has nobody to warm up with", () => {
  assert.equal(
    pickPeer([{ id: "a", email: "a@mine.com", lastReceivedAt: null }], "a"),
    null,
  );
});

test("quota never goes negative", () => {
  assert.equal(quotaRemaining(10, 3), 7);
  assert.equal(quotaRemaining(10, 14), 0);
});

test("reply rate is honoured and never exceeds its bounds", () => {
  assert.equal(shouldReply(0.35, () => 0.2), true);
  assert.equal(shouldReply(0.35, () => 0.9), false);
  assert.equal(shouldReply(0, () => 0), false);
  assert.equal(shouldReply(1, () => 0.999), true);
});

test("warmup content varies rather than repeating one template", () => {
  const a = warmupMessage(() => 0.1);
  const b = warmupMessage(() => 0.8);
  assert.notEqual(a.subject, b.subject);
  assert.ok(a.body.length > 20);
});

test("every message is assembled from one topic, so it reads as one note", () => {
  // Drawn deterministically from a topic id, then checked back: every line in
  // the body has to belong to the topic the subject came from. The old corpus
  // drew each line from a separate global pool, which produced paragraphs that
  // were grammatical and about nothing.
  for (let i = 0; i < 200; i += 1) {
    const message = warmupMessage(seededDraw(i));
    const topic = WARMUP_TOPICS.find((candidate) => candidate.id === message.topicId)!;
    assert.ok(topic, "message names a topic that exists");
    assert.ok(topic.subjects.includes(message.subject), message.subject);

    const known = new Set([...topic.openers, ...topic.bodies, ...topic.closers]);
    for (const line of bodyLines(message.body)) {
      assert.ok(known.has(line), `stray line: ${line}`);
    }
  }
});

test("a subject finds its way back to its topic, however many Re: it carries", () => {
  const topic = WARMUP_TOPICS[0]!;
  assert.equal(topicForSubject(topic.subjects[0]!)?.id, topic.id);
  assert.equal(topicForSubject(`Re: ${topic.subjects[0]!}`)?.id, topic.id);
  assert.equal(topicForSubject(`Re: Re:  ${topic.subjects[0]!}`)?.id, topic.id);
  assert.equal(topicForSubject("Something nobody wrote"), null);
  assert.equal(topicForSubject(null), null);
});

test("a reply stays on the topic of the thread it answers", () => {
  const topic = WARMUP_TOPICS[3]!;
  const subject = `Re: ${topic.subjects[1]!}`;
  const known = new Set([...topic.turns.flat(), ...REPLY_TAILS]);

  for (let depth = 1; depth <= 4; depth += 1) {
    for (let i = 0; i < 40; i += 1) {
      const body = warmupReply({ subject, depth, seed: `root-${i}@example.com` });
      for (const line of bodyLines(body)) {
        assert.ok(known.has(line), `stray reply line: ${line}`);
      }
    }
  }
});

test("the same thread always produces the same reply, whichever tick sends it", () => {
  const subject = "Re: Revised timeline";
  const first = warmupReply({ subject, depth: 1, seed: "root-a@example.com" });
  for (let i = 0; i < 20; i += 1) {
    assert.equal(warmupReply({ subject, depth: 1, seed: "root-a@example.com" }), first);
  }
  // A different thread, and a different turn of the same thread, must differ.
  assert.notEqual(warmupReply({ subject, depth: 1, seed: "root-b@example.com" }), first);
  assert.notEqual(warmupReply({ subject, depth: 2, seed: "root-a@example.com" }), first);
});

test("a conversation never says the same thing twice", () => {
  // Three replies is the deepest a thread goes, and each has its own written
  // turn. Every message in a conversation has to differ from the ones above it.
  for (let i = 0; i < 100; i += 1) {
    const seed = `thread-${i}@example.com`;
    const subject = WARMUP_TOPICS[i % WARMUP_TOPICS.length]!.subjects[0]!;
    const said = new Set<string>();
    for (let depth = 1; depth <= 3; depth += 1) {
      const body = warmupReply({ subject, depth, seed });
      assert.ok(!said.has(body), `repeated at depth ${depth}: ${body}`);
      said.add(body);
    }
  }
});

test("the corpus is deep enough that nothing repeats at real volume", () => {
  const size = corpusSize();
  // Seven mailboxes at five a day is ~12,800 warmup sends a year. The opening
  // pool has to dwarf that by orders of magnitude, or the same body goes out
  // twice to the same pair of accounts. Half a million is ~47 years of sending
  // before a repeat is even likely.
  assert.ok(size.topics >= 20, `topics: ${size.topics}`);
  assert.ok(size.subjects >= 100, `subjects: ${size.subjects}`);
  assert.ok(size.openings > 500_000, `openings: ${size.openings}`);
  assert.ok(size.replies >= 200, `replies: ${size.replies}`);
});

test("no two topics share a subject line, or a reply would jump topic", () => {
  const seen = new Map<string, string>();
  for (const topic of WARMUP_TOPICS) {
    for (const subject of topic.subjects) {
      const key = subject.toLowerCase();
      assert.equal(seen.get(key), undefined, `"${subject}" is in two topics`);
      seen.set(key, topic.id);
    }
  }
});

test("a warmup token verifies only for its own workspace", () => {
  const token = newWarmupToken("ws-1");
  assert.equal(isValidWarmupToken("ws-1", token), true);
  assert.equal(isValidWarmupToken("ws-2", token), false);
  assert.equal(isValidWarmupToken("ws-1", "forged.token"), false);
});

console.log("\ninbound prefilter");

function header(overrides: Partial<InboundHeader> = {}): InboundHeader {
  return {
    uid: 10,
    messageId: "<new@publisher.com>",
    inReplyTo: null,
    references: [],
    fromEmail: "editor@publisher.com",
    fromName: "Editor",
    toEmail: "me@example.com",
    subject: "Re: Guest post",
    receivedAt: "2026-08-20T09:00:00.000Z",
    headers: {},
    ...overrides,
  };
}

const EMPTY_CONTEXT = {
  ownMailboxes: new Set<string>(),
  storedMessageIds: new Set<string>(),
  outreachRecipients: new Set<string>(),
  outboundMessageIds: new Set<string>(),
};

test("mail already stored is a duplicate, and is never downloaded again", () => {
  assert.equal(
    decideInbound(header(), {
      ...EMPTY_CONTEXT,
      storedMessageIds: new Set(["<new@publisher.com>"]),
    }),
    "duplicate",
  );
});

test("peer warmup mail is counted from the envelope, not downloaded", () => {
  assert.equal(
    decideInbound(header({ fromEmail: "peer@mine.com" }), {
      ...EMPTY_CONTEXT,
      ownMailboxes: new Set(["peer@mine.com"]),
    }),
    "warmup",
  );
  assert.equal(
    decideInbound(header({ headers: { "x-ocrm-warmup": "token" } }), EMPTY_CONTEXT),
    "warmup",
  );
});

test("a bounce is always downloaded — the failed address is in the body", () => {
  assert.equal(
    decideInbound(
      header({
        fromEmail: "mailer-daemon@googlemail.com",
        subject: "Delivery Status Notification (Failure)",
      }),
      EMPTY_CONTEXT,
    ),
    "fetch",
  );
});

test("a reply from someone we emailed is downloaded", () => {
  assert.equal(
    decideInbound(header(), {
      ...EMPTY_CONTEXT,
      outreachRecipients: new Set(["editor@publisher.com"]),
    }),
    "fetch",
  );
});

test("a reply that only threads back to us is still downloaded", () => {
  // Publishers routinely answer from a different address than the one we wrote
  // to. Threading is what catches that, and the prefilter must never be
  // stricter than the storing path standing behind it — anything it drops here
  // is dropped for good.
  assert.equal(
    decideInbound(
      header({
        fromEmail: "someone-else@publisher.com",
        references: ["<ours-1@crm>", "<ours-2@crm>"],
      }),
      { ...EMPTY_CONTEXT, outboundMessageIds: new Set(["<ours-2@crm>"]) },
    ),
    "fetch",
  );
});

test("the owner's ordinary personal mail is skipped without being read", () => {
  assert.equal(
    decideInbound(
      header({ fromEmail: "mum@family.example", subject: "Sunday" }),
      EMPTY_CONTEXT,
    ),
    "ignored",
  );
});

test("every reference in a batch is gathered for one query", () => {
  const ids = referencedMessageIds([
    header({ inReplyTo: "<a@crm>", references: ["<a@crm>", "<b@crm>"] }),
    header({ uid: 11, inReplyTo: "<c@crm>", references: [] }),
  ]);
  assert.deepEqual([...ids].sort(), ["<a@crm>", "<b@crm>", "<c@crm>"]);
});

test("no references and an unknown sender is not linked to outreach", () => {
  assert.equal(
    isLinkedToOutreach(header(), {
      outreachRecipients: new Set<string>(),
      outboundMessageIds: new Set<string>(),
    }),
    false,
  );
});

console.log("\nheader parsing");

test("a folded References header is joined back up", () => {
  // References is the header most likely to be folded, and it is the one that
  // matters most: truncating it at the first fold loses the thread.
  const parsed = parseHeaderBlock(
    "References: <one@crm>\r\n <two@crm>\r\n\t<three@crm>\r\nSubject: Hello\r\n",
  );
  assert.equal(parsed["references"], "<one@crm> <two@crm> <three@crm>");
  assert.equal(parsed["subject"], "Hello");
});

test("header names are lower-cased, and a line with no colon is ignored", () => {
  const parsed = parseHeaderBlock("Content-Type: multipart/report\r\n\r\nX-Junk\r\n");
  assert.equal(parsed["content-type"], "multipart/report");
  assert.equal(parsed["x-junk"], undefined);
});

test("the fetched headers cover everything the classifier reads", () => {
  // The prefilter classifies from headers alone, so a header the classifier
  // consults but the fetch never asks for is a silent misclassification —
  // warmup mail landing in the inbox, or an autoresponder counted as a reply.
  for (const field of [
    WARMUP_HEADER,
    "content-type",
    "auto-submitted",
    "precedence",
    "x-autoreply",
    "x-autorespond",
    "x-auto-response-suppress",
  ]) {
    assert.ok(
      (HEADER_FIELDS as readonly string[]).includes(field),
      `not fetched: ${field}`,
    );
  }
});

console.log("\nhealth scoring");

const CLEAN: HealthSignals = {
  sent7d: 200,
  bounceRate: 0,
  complaintRate: 0,
  warmupSpamRate: 0,
  spfOk: true,
  dkimOk: true,
  dmarcOk: true,
  blacklists: [],
};

test("a clean mailbox scores 100 and stays healthy", () => {
  const verdict = scoreMailbox(CLEAN);
  assert.equal(verdict.score, 100);
  assert.equal(verdict.status, "healthy");
  assert.deepEqual(verdict.issues, []);
});

test("a high bounce rate pauses the mailbox", () => {
  const verdict = scoreMailbox({ ...CLEAN, bounceRate: 0.12 });
  assert.equal(verdict.status, "paused");
  assert.ok(verdict.score < 70);
});

test("a moderate bounce rate warns without stopping sending", () => {
  assert.equal(scoreMailbox({ ...CLEAN, bounceRate: 0.05 }).status, "warning");
});

test("low volume never pauses on a noisy rate", () => {
  // 1 bounce out of 3 sends is 33% — meaningless, and must not pause.
  const verdict = scoreMailbox({ ...CLEAN, sent7d: 3, bounceRate: 0.33 });
  assert.equal(verdict.status, "warning");
});

test("a blacklisting pauses immediately", () => {
  const verdict = scoreMailbox({ ...CLEAN, blacklists: ["Spamhaus DBL"] });
  assert.equal(verdict.status, "paused");
  assert.match(verdict.issues.join(" "), /Spamhaus/);
});

test("warmup landing in spam escalates from warning to pause", () => {
  assert.equal(scoreMailbox({ ...CLEAN, warmupSpamRate: 0.3 }).status, "warning");
  assert.equal(scoreMailbox({ ...CLEAN, warmupSpamRate: 0.7 }).status, "paused");
});

test("missing DNS auth warns but never pauses — pausing would not fix it", () => {
  const verdict = scoreMailbox({
    ...CLEAN,
    spfOk: false,
    dkimOk: false,
    dmarcOk: false,
  });
  assert.equal(verdict.status, "warning");
  assert.equal(verdict.issues.length, 3);
});

test("complaints are judged on a far tighter threshold than bounces", () => {
  assert.equal(scoreMailbox({ ...CLEAN, complaintRate: 0.002 }).status, "warning");
  assert.equal(scoreMailbox({ ...CLEAN, complaintRate: 0.01 }).status, "paused");
});

test("the score is clamped to 0–100", () => {
  const verdict = scoreMailbox({
    sent7d: 500,
    bounceRate: 0.5,
    complaintRate: 0.5,
    warmupSpamRate: 1,
    spfOk: false,
    dkimOk: false,
    dmarcOk: false,
    blacklists: ["Spamhaus DBL", "SURBL"],
  });
  assert.ok(verdict.score >= 0);
  assert.equal(verdict.status, "paused");
});

test("rate() is safe when nothing has been sent", () => {
  assert.equal(rate(0, 0), 0);
  assert.equal(rate(3, 0), 0);
  assert.equal(rate(1, 4), 0.25);
});

console.log("\ndeal export");

function deal(
  domain: string,
  prices: { niche: string; price: number }[],
  overrides: Partial<DealWithPrices> = {},
): DealWithPrices {
  return {
    id: `id-${domain}`,
    workspace_id: "ws",
    contact_id: `contact-${domain}`,
    conversation_id: null,
    domain,
    link_type: "dofollow",
    placement_type: "guest post",
    tat_days: 7,
    da: 40,
    dr: 55,
    monthly_traffic: 12000,
    spam_score: 2,
    word_count: 1000,
    content_by: "us",
    max_links: 2,
    payment_terms: "50% upfront",
    payment_method: "PayPal",
    currency: "USD",
    status: "negotiating",
    notes: null,
    created_by: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
    deal_prices: prices.map((price, index) => ({
      id: `price-${domain}-${index}`,
      deal_id: `id-${domain}`,
      niche: price.niche,
      price: price.price,
      currency: "USD",
      created_at: "2026-08-01T00:00:00Z",
    })),
    ...overrides,
  };
}

test("a column is created for every niche across the export", () => {
  const grid = buildExportGrid([
    deal("a.com", [{ niche: "General", price: 150 }]),
    deal("b.com", [
      { niche: "Casino", price: 400 },
      { niche: "CBD", price: 350 },
    ]),
  ]);
  assert.ok(grid.headers.includes("General price"));
  assert.ok(grid.headers.includes("Casino price"));
  assert.ok(grid.headers.includes("CBD price"));
  assert.equal(grid.rows.length, 2);
});

test("niche columns follow taxonomy order and junk labels get no column", () => {
  const niches = nicheColumns([
    deal("a.com", [
      { niche: "30 Days Footer Text Link", price: 30 },
      { niche: "Casino", price: 400 },
      { niche: "General", price: 150 },
    ]),
  ]);
  assert.deepEqual(niches, ["General", "Casino"]);
});

test("an absurd price is dropped, not filed on the deal", () => {
  const quote = parseQuote("General $150\nPremium placement $90,028");
  assert.equal(quote.prices.length, 1);
  assert.equal(quote.prices[0]?.niche, "General");
});

test("a niche a publisher does not quote is blank, not zero", () => {
  const grid = buildExportGrid([
    deal("a.com", [{ niche: "General", price: 150 }]),
    deal("b.com", [{ niche: "Casino", price: 400 }]),
  ]);
  const generalIndex = grid.headers.indexOf("General price");
  // b.com quoted no General price — must not read as free.
  assert.equal(grid.rows[1]?.[generalIndex], null);
  assert.equal(grid.rows[0]?.[generalIndex], 150);
});

test("the contact email is carried into the export", () => {
  const grid = buildExportGrid([deal("a.com", [{ niche: "General", price: 150 }])], {
    contactEmails: new Map([["contact-a.com", "editor@a.com"]]),
  });
  assert.ok(grid.rows[0]?.includes("editor@a.com"));
});

test("the mailbox the deal was closed on is carried into the export", () => {
  const one = deal("a.com", [{ niche: "General", price: 150 }]);
  const grid = buildExportGrid([one], {
    dealMailboxes: new Map([[one.id, "outreach@mine.com"]]),
  });
  const index = grid.headers.indexOf("Closed on");
  assert.ok(index > -1, "the export has a Closed on column");
  assert.equal(grid.rows[0]?.[index], "outreach@mine.com");
});

test("a deal with no known mailbox exports as blank, not as undefined", () => {
  const grid = buildExportGrid([deal("a.com", [{ niche: "General", price: 150 }])]);
  const index = grid.headers.indexOf("Closed on");
  assert.equal(grid.rows[0]?.[index], "");
});

test("TSV stays column-aligned even with messy text", () => {
  const grid = buildExportGrid([
    deal("a.com", [{ niche: "General", price: 150 }], {
      notes: "Line one\nLine two\twith a tab",
    }),
  ]);
  const lines = gridToTsv(grid).split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0]?.split("\t").length, lines[1]?.split("\t").length);
});

test("CSV quotes commas and quotes correctly", () => {
  const grid = buildExportGrid([
    deal("a.com", [{ niche: "General", price: 150 }], {
      notes: 'Says "yes", eventually',
    }),
  ]);
  assert.ok(gridToCsv(grid).includes('"Says ""yes"", eventually"'));
});

test("the API shape groups metrics, content and payment", () => {
  const shaped = toApiShape(
    deal("a.com", [{ niche: "General", price: 150 }]),
    "editor@a.com",
  );
  assert.equal(shaped.domain, "a.com");
  assert.equal(shaped.contact_email, "editor@a.com");
  assert.equal(shaped.metrics.dr, 55);
  assert.equal(shaped.payment.method, "PayPal");
  assert.deepEqual(shaped.prices, [
    { niche: "General", price: 150, currency: "USD" },
  ]);
});

console.log("\ndeal filtering");

test("a price range matches only within the named niche", () => {
  const subject = deal("a.com", [
    { niche: "General", price: 150 },
    { niche: "Casino", price: 900 },
  ]);
  assert.equal(
    matchesPriceFilters(subject, { niche: "Casino", maxPrice: 500 }),
    false,
  );
  assert.equal(
    matchesPriceFilters(subject, { niche: "General", maxPrice: 500 }),
    true,
  );
});

test("a publisher who does not quote the niche is excluded", () => {
  const subject = deal("a.com", [{ niche: "General", price: 150 }]);
  assert.equal(matchesPriceFilters(subject, { niche: "Casino" }), false);
});

test("no price filter matches everything, including empty rate cards", () => {
  assert.equal(matchesPriceFilters(deal("a.com", []), {}), true);
});

test("filters parse from query params, ignoring junk", () => {
  const parsed = parseDealFilters(
    new URLSearchParams("status=live&min_price=100&max_tat=abc&niche=CBD"),
  );
  assert.equal(parsed.status, "live");
  assert.equal(parsed.minPrice, 100);
  assert.equal(parsed.maxTat, undefined);
  assert.equal(parsed.niche, "CBD");
});

test("the mailbox filter parses from the query string", () => {
  const parsed = parseDealFilters(new URLSearchParams("mailbox=mb-1"));
  assert.equal(parsed.mailboxId, "mb-1");
  assert.equal(parseDealFilters(new URLSearchParams()).mailboxId, undefined);
});

test("deals filter down to the mailbox they were closed on", () => {
  const first = deal("a.com", [{ niche: "General", price: 150 }]);
  const second = deal("b.com", [{ niche: "General", price: 200 }]);
  const third = deal("c.com", [{ niche: "General", price: 250 }]);
  const map = new Map([
    [first.id, "mb-1"],
    [second.id, "mb-2"],
  ]);

  assert.deepEqual(
    filterByMailbox([first, second, third], map, "mb-1").map((d) => d.domain),
    ["a.com"],
  );
  // A deal nothing could be resolved for is findable too, rather than being
  // invisible under every filter value.
  assert.deepEqual(
    filterByMailbox([first, second, third], map, "none").map((d) => d.domain),
    ["c.com"],
  );
  assert.equal(filterByMailbox([first, second, third], map, undefined).length, 3);
});

test("the deal cap is 80,000, not the old silent 1,000", () => {
  assert.equal(DEALS_MAX_LIMIT, 80_000);
  assert.equal(resolveDealLimit(undefined), 80_000);
  assert.equal(resolveDealLimit(250), 250);
  assert.equal(resolveDealLimit(999_999), 80_000);
  assert.equal(resolveDealLimit(0), 0);
  assert.equal(resolveDealLimit(Number.NaN), 80_000);
});

console.log("\ninbox paging");

test("inbox pages clamp into the pages that exist, up to 2,000,000 threads", () => {
  assert.equal(INBOX_MAX_THREADS, 2_000_000);
  assert.deepEqual(resolveInboxPage("1", 1206), {
    page: 1,
    totalPages: 25,
    offset: 0,
  });
  assert.deepEqual(resolveInboxPage("25", 1206), {
    page: 25,
    totalPages: 25,
    offset: 1200,
  });
  // Past the end lands on the last page instead of an empty list.
  assert.equal(resolveInboxPage("999", 1206).page, 25);
  assert.equal(resolveInboxPage("junk", 1206).page, 1);
  assert.equal(resolveInboxPage(undefined, 0).totalPages, 1);
  assert.equal(resolveInboxPage("40000", 2_000_000).offset, 1_999_950);
});

test("inbox filters parse to the three known views", () => {
  assert.equal(parseInboxFilter("unread"), "unread");
  assert.equal(parseInboxFilter("all"), "all");
  assert.equal(parseInboxFilter("open"), "open");
  assert.equal(parseInboxFilter("anything-else"), "open");
  assert.equal(parseInboxFilter(undefined), "open");
});

console.log("\nreporting");

test("totals compute reply and bounce rates", () => {
  const summary = totals([
    { date: "2026-08-14", sent: 100, replies: 8, bounces: 2 },
    { date: "2026-08-15", sent: 100, replies: 12, bounces: 4 },
  ]);
  assert.equal(summary.sent, 200);
  assert.equal(summary.replyRate, 0.1);
  assert.equal(summary.bounceRate, 0.03);
});

test("a period with no sends reports 0%, not NaN", () => {
  const summary = totals([{ date: "2026-08-14", sent: 0, replies: 0, bounces: 0 }]);
  assert.equal(summary.replyRate, 0);
  assert.ok(Number.isFinite(summary.bounceRate));
});

test("the day series is dense, so quiet days show as zero", () => {
  const series = buildDailySeries(
    3,
    {
      sent: ["2026-08-16T10:00:00Z", "2026-08-16T11:00:00Z"],
      replies: ["2026-08-14T09:00:00Z"],
      bounces: [],
    },
    new Date("2026-08-16T12:00:00Z"),
  );
  assert.equal(series.length, 3);
  assert.deepEqual(
    series.map((point) => point.date),
    ["2026-08-14", "2026-08-15", "2026-08-16"],
  );
  assert.equal(series[2]?.sent, 2);
  assert.equal(series[1]?.sent, 0);
  assert.equal(series[0]?.replies, 1);
});

test("timestamps outside the window are ignored, not misfiled", () => {
  const series = buildDailySeries(
    2,
    { sent: ["2026-01-01T10:00:00Z"], replies: [], bounces: [] },
    new Date("2026-08-16T12:00:00Z"),
  );
  assert.equal(series.reduce((total, point) => total + point.sent, 0), 0);
});

test("niche summary counts agreed, ordered and live as won", () => {
  const summary = summariseByNiche([
    { niche: "General", price: 150, status: "live" },
    { niche: "General", price: 250, status: "negotiating" },
    { niche: "Casino", price: 400, status: "ordered" },
    { niche: "Casino", price: 600, status: "rejected" },
  ]);

  const general = summary.find((row) => row.niche === "General")!;
  assert.equal(general.quoted, 2);
  assert.equal(general.won, 1);
  assert.equal(general.wonValue, 150);
  assert.equal(general.averagePrice, 200);
  assert.equal(general.lowestPrice, 150);
  assert.equal(general.highestPrice, 250);

  const casino = summary.find((row) => row.niche === "Casino")!;
  assert.equal(casino.wonValue, 400);
});

test("niches are ordered by won value", () => {
  const summary = summariseByNiche([
    { niche: "Small", price: 50, status: "live" },
    { niche: "Big", price: 900, status: "live" },
  ]);
  assert.equal(summary[0]?.niche, "Big");
});

test("the funnel converts each step against the previous one", () => {
  const funnel = buildFunnel({
    contacted: 200,
    replied: 40,
    dealsLogged: 20,
    dealsWon: 5,
  });
  assert.equal(funnel[1]?.rate, 0.2);
  assert.equal(funnel[2]?.rate, 0.5);
  assert.equal(funnel[3]?.rate, 0.25);
});

test("an empty funnel does not divide by zero", () => {
  const funnel = buildFunnel({ contacted: 0, replied: 0, dealsLogged: 0, dealsWon: 0 });
  assert.ok(funnel.every((step) => Number.isFinite(step.rate)));
});

console.log("\ncontact import parsing");

test("reads a spreadsheet paste with tab-separated website and email", () => {
  const result = parseContactImport("https://example.com\tjane@example.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.email, "jane@example.com");
  assert.equal(result.rows[0]?.domain, "example.com");
  assert.ok(result.rows[0]?.website?.includes("example.com"));
});

test("reads comma separated, in either order", () => {
  const a = parseContactImport("example.com, jane@example.com");
  const b = parseContactImport("jane@example.com, example.com");
  assert.equal(a.rows[0]?.email, "jane@example.com");
  assert.equal(b.rows[0]?.email, "jane@example.com");
  assert.equal(a.rows[0]?.domain, "example.com");
  assert.equal(b.rows[0]?.domain, "example.com");
});

test("an email on its own derives the domain from the address", () => {
  const result = parseContactImport("editor@blog.co.uk");
  assert.equal(result.rows[0]?.domain, "blog.co.uk");
  assert.equal(result.rows[0]?.website, null);
});

test("a website on its own is queued for scraping, not made a contact", () => {
  const result = parseContactImport("https://nocontact.com");
  assert.equal(result.rows.length, 0);
  assert.equal(result.websitesOnly.length, 1);
});

test("a name is kept whole when a real separator is present", () => {
  const result = parseContactImport("Jane Doe, example.com, jane@example.com");
  assert.equal(result.rows[0]?.firstName, "Jane");
  assert.equal(result.rows[0]?.lastName, "Doe");
});

test("space separated still splits when there is no other separator", () => {
  const result = parseContactImport("example.com jane@example.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.email, "jane@example.com");
});

test("a spreadsheet header row is ignored", () => {
  const result = parseContactImport("Website\tEmail\nexample.com\tjane@example.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.skipped.length, 0);
});

test("numeric metric columns are not mistaken for names", () => {
  const result = parseContactImport("example.com\tjane@example.com\t55\t72");
  assert.equal(result.rows[0]?.firstName, null);
  assert.equal(result.rows[0]?.lastName, null);
});

test("duplicate addresses collapse to one row", () => {
  const result = parseContactImport("jane@example.com\nJANE@example.com");
  assert.equal(result.rows.length, 1);
});

test("angle brackets and trailing punctuation are stripped", () => {
  const result = parseContactImport("<jane@example.com>,");
  assert.equal(result.rows[0]?.email, "jane@example.com");
});

test("a junk line is reported rather than silently dropped", () => {
  const result = parseContactImport("just some words here");
  assert.equal(result.rows.length, 0);
  assert.equal(result.skipped.length, 1);
});


console.log("\npaired column import");

test("pairs two columns line by line", () => {
  const result = pairColumns(
    "example.com\nanother.co.uk",
    "jane@example.com\neditor@another.co.uk",
  );
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0]?.email, "jane@example.com");
  assert.equal(result.rows[0]?.domain, "example.com");
  assert.equal(result.rows[1]?.domain, "another.co.uk");
});

test("a blank cell mid-column does not shift later rows", () => {
  const result = pairColumns(
    "first.com\n\nthird.com",
    "a@first.com\nb@orphan.com\nc@third.com",
  );
  assert.equal(result.rows.length, 3);
  // b@ had no website, so its domain falls back to the address, and c@ must
  // still be paired with third.com rather than being pulled up a row.
  assert.equal(result.rows[1]?.domain, "orphan.com");
  assert.equal(result.rows[2]?.domain, "third.com");
});

test("more websites than emails queues the leftovers for scraping", () => {
  const result = pairColumns("a.com\nb.com\nc.com", "one@a.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.websitesOnly.length, 2);
});

test("more emails than websites still creates every contact", () => {
  const result = pairColumns("a.com", "one@a.com\ntwo@b.com\nthree@c.com");
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[1]?.website, null);
  assert.equal(result.rows[1]?.domain, "b.com");
});

test("emails only is a valid import", () => {
  const result = pairColumns("", "solo@example.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.website, null);
});

test("websites only becomes a scrape queue, not contacts", () => {
  const result = pairColumns("a.com\nb.com", "");
  assert.equal(result.rows.length, 0);
  assert.equal(result.websitesOnly.length, 2);
});

test("matching header rows on both columns are dropped together", () => {
  const result = pairColumns("Website\nexample.com", "Email\njane@example.com");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.domain, "example.com");
});

test("trailing blank lines from a spreadsheet copy are ignored", () => {
  const result = pairColumns("a.com\n\n\n", "one@a.com\n\n\n");
  assert.equal(result.rows.length, 1);
  assert.equal(result.skipped.length, 0);
});

test("a malformed address is reported with its row number", () => {
  const result = pairColumns("a.com", "not-an-email");
  assert.equal(result.rows.length, 0);
  assert.equal(result.skipped.length, 1);
  assert.ok(result.skipped[0]?.line.includes("row 1"));
});

test("duplicate addresses across rows collapse to one", () => {
  const result = pairColumns("a.com\nb.com", "same@x.com\nSAME@x.com");
  assert.equal(result.rows.length, 1);
});


console.log("\nseparate one combined paste into two columns");

test("splits tab-separated rows into website and email columns", () => {
  const { websites, emails } = separateCombined(
    "example.com\tjane@example.com\nanother.co.uk\teditor@another.co.uk",
  );
  assert.equal(websites, "example.com\nanother.co.uk");
  assert.equal(emails, "jane@example.com\neditor@another.co.uk");
  // Round-trips through the pairer the two boxes actually use.
  const paired = pairColumns(websites, emails);
  assert.equal(paired.rows.length, 2);
  assert.equal(paired.rows[0]?.domain, "example.com");
});

test("either order on the line still lands on the right side", () => {
  const { websites, emails } = separateCombined(
    "jane@example.com, example.com",
  );
  assert.equal(websites, "example.com");
  assert.equal(emails, "jane@example.com");
});

test("a Website/Email header row is dropped, not turned into a blank pair", () => {
  const { websites, emails } = separateCombined(
    "Website\tEmail\nexample.com\tjane@example.com",
  );
  assert.equal(websites, "example.com");
  assert.equal(emails, "jane@example.com");
});

test("a row missing its email keeps the website lined up", () => {
  const { websites, emails } = separateCombined(
    "first.com\ta@first.com\nsecond.com\nthird.com\tc@third.com",
  );
  // second.com has no address, so its email slot is blank and third.com stays
  // paired with c@third.com rather than being pulled up a row.
  assert.equal(websites, "first.com\nsecond.com\nthird.com");
  assert.equal(emails, "a@first.com\n\nc@third.com");
  const paired = pairColumns(websites, emails);
  assert.equal(paired.rows.length, 2);
  assert.equal(paired.websitesOnly.length, 1);
});

test("a stacked block — all sites then all emails — is gathered in order", () => {
  const { websites, emails } = separateCombined(
    "a.com\nb.com\none@a.com\ntwo@b.com",
  );
  assert.equal(websites, "a.com\nb.com");
  assert.equal(emails, "one@a.com\ntwo@b.com");
});

test("combined cell in one line is split by the pairer, not lost", () => {
  const { websites, emails } = separateCombined("facebook.com,info@facebook.com");
  assert.equal(websites, "facebook.com");
  assert.equal(emails, "info@facebook.com");
});


console.log("\nreports engagement roll-up");

const trackedMeta = (
  open: number,
  click: number,
  mode: "opens" | "opens_and_clicks" = "opens_and_clicks",
) => ({
  tracking: {
    mode,
    open: { count: open, first_at: null, last_at: null },
    click: { count: click, first_at: null, last_at: null },
  },
});

test("counts opened and clicked emails and their totals", () => {
  const summary = summariseEngagement([
    trackedMeta(3, 1),
    trackedMeta(2, 0),
    trackedMeta(0, 0),
  ]);
  assert.equal(summary.sent, 3);
  assert.equal(summary.tracked, 3);
  assert.equal(summary.openedEmails, 2);
  assert.equal(summary.opens, 5);
  assert.equal(summary.clickedEmails, 1);
  assert.equal(summary.clicks, 1);
});

test("rates are out of tracked emails, not every email sent", () => {
  // One tracked-and-opened, one untracked (warmup / pre-tracking) — the
  // untracked one must not drag the open rate down to 50%.
  const summary = summariseEngagement([trackedMeta(1, 0), { kind: "warmup" }, null]);
  assert.equal(summary.sent, 3);
  assert.equal(summary.tracked, 1);
  assert.equal(summary.openRate, 1);
});

test("click-tracked counts only opens_and_clicks mode", () => {
  const summary = summariseEngagement([
    trackedMeta(1, 0, "opens"),
    trackedMeta(1, 1, "opens_and_clicks"),
  ]);
  assert.equal(summary.tracked, 2);
  assert.equal(summary.clickTracked, 1);
});


console.log("\nwarmup-aware sending allowance");

test("a mailbox with no warmup row keeps its configured limit", () => {
  assert.equal(sendingAllowance(50, null), 50);
});

test("warmup switched off is an explicit choice and is not overridden", () => {
  assert.equal(
    sendingAllowance(50, { enabled: false, currentDailyVolume: 5, targetDailyVolume: 40 }),
    50,
  );
});

test("while ramping, real sending is held to the volume reached so far", () => {
  assert.equal(
    sendingAllowance(50, { enabled: true, currentDailyVolume: 7, targetDailyVolume: 40 }),
    7,
  );
});

test("a limit below the warmed volume still wins — it is the stricter of the two", () => {
  assert.equal(
    sendingAllowance(3, { enabled: true, currentDailyVolume: 20, targetDailyVolume: 40 }),
    3,
  );
});

test("once the ramp reaches target the configured limit applies again", () => {
  assert.equal(
    sendingAllowance(50, { enabled: true, currentDailyVolume: 40, targetDailyVolume: 40 }),
    50,
  );
});

test("a mailbox reset to zero after a health pause sends nothing until it climbs", () => {
  assert.equal(
    sendingAllowance(50, { enabled: true, currentDailyVolume: 0, targetDailyVolume: 40 }),
    0,
  );
});

test("a healthy mailbox gets its full limit even mid-ramp, so it can hit target", () => {
  assert.equal(
    sendingAllowance(50, { enabled: true, currentDailyVolume: 7, targetDailyVolume: 40 }, "healthy"),
    50,
  );
});

test("a warning mailbox keeps the ramp cap — it is not pushed to full volume", () => {
  assert.equal(
    sendingAllowance(50, { enabled: true, currentDailyVolume: 7, targetDailyVolume: 40 }, "warning"),
    7,
  );
});


console.log("\nmailbox failover");

const healthyBox = (id: string, lastSend: string | null = null): RotationMailbox => ({
  id,
  email: `${id}@example.com`,
  daily_limit: 50,
  sent_today: 0,
  // The Pakistan workspace day, matching rotation's sentToday — a UTC
  // date here made "at cap" fixtures read as fresh every PKT morning.
  sent_today_date: workspaceDay(),
  min_gap_seconds: 10,
  max_gap_seconds: 10,
  last_send_at: lastSend,
  is_active: true,
  health_status: "healthy",
});

test("a follow-up stays on its assigned mailbox while that mailbox is usable", () => {
  const pool = [healthyBox("a"), healthyBox("b")];
  const result = mailboxForContact("a", pool, { ignoreRest: true });
  assert.equal(result.mailbox?.id, "a");
  assert.equal(result.switched, false);
});

test("a mailbox merely resting is waited for, not swapped out", () => {
  const resting = { ...healthyBox("a"), last_send_at: new Date().toISOString() };
  const pool = [resting, healthyBox("b")];
  const result = mailboxForContact("a", pool, { now: new Date() });
  assert.equal(result.mailbox, null);
  assert.equal(result.waiting, true);
  assert.equal(result.switched, false);
});

test("a mailbox at its daily cap is waited for, not swapped out", () => {
  const full = { ...healthyBox("a"), sent_today: 50 };
  const pool = [full, healthyBox("b")];
  const result = mailboxForContact("a", pool, { ignoreRest: true });
  assert.equal(result.mailbox, null);
  assert.equal(result.waiting, true);
  assert.equal(result.switched, false);
});

test("a follow-up overdue 48h+ switches off a capped mailbox", () => {
  const full = { ...healthyBox("a"), sent_today: 50 };
  const pool = [full, healthyBox("b")];
  const result = mailboxForContact("a", pool, {
    ignoreRest: true,
    followupDueAt: new Date(Date.now() - 72 * 3_600_000).toISOString(),
  });
  assert.equal(result.mailbox?.id, "b");
  assert.equal(result.switched, true);
  assert.equal(result.switchReason, "overdue_daily_cap");
  // Merely resting (capacity left) still waits, however overdue.
  const resting = { ...healthyBox("a"), last_send_at: new Date().toISOString() };
  const waited = mailboxForContact("a", [resting, healthyBox("b")], {
    now: new Date(),
    followupDueAt: new Date(Date.now() - 72 * 3_600_000).toISOString(),
  });
  assert.equal(waited.mailbox, null);
  assert.equal(waited.waiting, true);
});

test("a mailbox absent from the pool hands the step to a healthy one", () => {
  // loadMailboxes filters out paused and inactive mailboxes, so 'gone' is how
  // a health-paused mailbox presents itself here.
  const pool = [healthyBox("b")];
  const result = mailboxForContact("a", pool, { ignoreRest: true });
  assert.equal(result.mailbox?.id, "b");
  assert.equal(result.switched, true);
  assert.equal(result.waiting, false);
});

test("with nothing healthy left it waits rather than inventing a sender", () => {
  const result = mailboxForContact("a", [], { ignoreRest: true });
  assert.equal(result.mailbox, null);
  assert.equal(result.waiting, true);
  assert.equal(result.switched, false);
});

test("a first send with no assignment is not a switch", () => {
  const result = mailboxForContact(null, [healthyBox("a")], { ignoreRest: true });
  assert.equal(result.mailbox?.id, "a");
  assert.equal(result.switched, false);
});


console.log("\nwarmup conversation threads");

test("the original message is always eligible for its single reply", () => {
  // Depth 1 is the ordinary case and must not depend on the conversation draw.
  assert.equal(shouldContinueThread(1, "anything@example.com"), true);
  assert.equal(shouldContinueThread(1, null), true);
});

test("a one-off thread stops after that first reply", () => {
  // everyN of 1000 makes the conversation draw effectively never fire.
  assert.equal(shouldContinueThread(2, "some-id@example.com", 1000), false);
});

test("roughly one thread in two is picked for a conversation", () => {
  let picked = 0;
  const total = 4000;
  for (let i = 0; i < total; i += 1) {
    if (isConversationThread(`msg-${i}@example.com`)) picked += 1;
  }
  const share = picked / total;
  // Hash-derived, so not exactly 50% — but it must be in the right region,
  // not 0% (never converses) or 100% (always does).
  assert.ok(share > 0.35 && share < 0.65, `share was ${share}`);
});

test("the decision for one thread is stable across repeated calls", () => {
  const id = "stable-thread@example.com";
  const first = isConversationThread(id);
  for (let i = 0; i < 50; i += 1) {
    assert.equal(isConversationThread(id), first);
  }
});

test("a conversation runs to three or four messages, never more", () => {
  for (let i = 0; i < 500; i += 1) {
    const id = `len-${i}@example.com`;
    const length = conversationLength(id);
    assert.ok(length === 3 || length === 4, `length was ${length}`);
  }
});

test("a conversation continues while short and stops at its target", () => {
  // Find an id that was actually drawn as a conversation.
  let id = "";
  for (let i = 0; i < 1000; i += 1) {
    const candidate = `conv-${i}@example.com`;
    if (isConversationThread(candidate)) {
      id = candidate;
      break;
    }
  }
  assert.ok(id, "expected at least one conversation thread in 1000 ids");

  const target = conversationLength(id);
  assert.equal(shouldContinueThread(target - 1, id), true);
  assert.equal(shouldContinueThread(target, id), false);
  assert.equal(shouldContinueThread(target + 1, id), false);
});

test("a thread with no root id never becomes a conversation", () => {
  assert.equal(shouldContinueThread(2, null), false);
  assert.equal(isConversationThread(null), false);
});

test("depth below one is not repliable", () => {
  assert.equal(shouldContinueThread(0, "x@example.com"), false);
});


console.log("\nper-domain address selection");

const c = (email: string, domain: string | null = null) => ({
  id: email,
  email,
  domain: domain ?? email.split("@")[1] ?? null,
});

test("a named person outranks every shared inbox", () => {
  assert.ok(addressRank("jane.doe@site.com") < addressRank("editor@site.com"));
  assert.ok(addressRank("jane.doe@site.com") < addressRank("info@site.com"));
});

test("editorial contacts outrank generic ones", () => {
  assert.ok(addressRank("editor@site.com") < addressRank("info@site.com"));
  assert.ok(addressRank("content@site.com") < addressRank("support@site.com"));
});

test("addresses that should never be pitched rank last", () => {
  assert.ok(addressRank("noreply@site.com") > addressRank("support@site.com"));
  assert.ok(addressRank("privacy@site.com") > addressRank("info@site.com"));
  assert.ok(addressRank("webmaster@site.com") > addressRank("admin@site.com"));
});

test("trailing digits do not defeat role detection", () => {
  assert.equal(addressRank("info2@site.com"), addressRank("info@site.com"));
});

test("keeps the best one per domain and drops the rest", () => {
  const plan = planDomainDedupe([
    c("info@site.com"),
    c("jane@site.com"),
    c("noreply@site.com"),
    c("editor@site.com"),
  ]);
  assert.equal(plan.keep.length, 1);
  assert.equal(plan.keep[0]?.email, "jane@site.com");
  assert.equal(plan.drop.length, 3);
});

test("keeping two per domain takes the top two by rank", () => {
  const plan = planDomainDedupe(
    [c("info@site.com"), c("jane@site.com"), c("editor@site.com")],
    2,
  );
  assert.deepEqual(
    plan.keep.map((row) => row.email),
    ["jane@site.com", "editor@site.com"],
  );
  assert.equal(plan.drop.length, 1);
});

test("a domain with a single address never lands in drop", () => {
  const plan = planDomainDedupe([c("info@one.com"), c("info@two.com")]);
  assert.equal(plan.keep.length, 2);
  assert.equal(plan.drop.length, 0);
});

test("contacts with no domain are always kept", () => {
  const plan = planDomainDedupe([
    { id: "a", email: "someone@x.com", domain: null },
    { id: "b", email: "other@x.com", domain: null },
  ]);
  assert.equal(plan.keep.length, 2);
  assert.equal(plan.drop.length, 0);
});

test("domains are matched case-insensitively", () => {
  const plan = planDomainDedupe([
    c("a@site.com", "Site.com"),
    c("b@site.com", "site.com"),
  ]);
  assert.equal(plan.keep.length, 1);
  assert.equal(plan.drop.length, 1);
});

test("the same input always splits the same way", () => {
  const input = [c("info@site.com"), c("hello@site.com"), c("team@site.com")];
  const first = planDomainDedupe(input).keep[0]?.email;
  for (let i = 0; i < 20; i += 1) {
    assert.equal(planDomainDedupe(input).keep[0]?.email, first);
  }
});

test("duplicate domains are listed worst first", () => {
  const dupes = duplicateDomains([
    c("a@one.com"),
    c("b@one.com"),
    c("c@one.com"),
    c("a@two.com"),
    c("b@two.com"),
    c("a@three.com"),
  ]);
  assert.deepEqual(dupes, [
    { domain: "one.com", count: 3 },
    { domain: "two.com", count: 2 },
  ]);
});


console.log("\none send per mailbox per batch");

const poolBox = (id: string): RotationMailbox => ({
  id,
  email: `${id}@example.com`,
  daily_limit: 50,
  sent_today: 0,
  sent_today_date: new Date().toISOString().slice(0, 10),
  min_gap_seconds: 5400,
  max_gap_seconds: 7200,
  last_send_at: null,
  is_active: true,
  health_status: "healthy",
});

test("recordSend makes a mailbox ineligible until its gap elapses", () => {
  const box = poolBox("a");
  const now = new Date("2026-08-17T10:00:00Z");
  assert.equal(isEligible(box, { now }), true);

  recordSend(box, now);
  assert.equal(isEligible(box, { now }), false);
});

test("recordSend counts against the daily limit", () => {
  const box = poolBox("a");
  const now = new Date("2026-08-17T10:00:00Z");
  recordSend(box, now);
  recordSend(box, now);
  assert.equal(remainingCapacity(box, now), 48);
});

test("a send on a new day restarts the daily count", () => {
  const box = poolBox("a");
  box.sent_today = 40;
  box.sent_today_date = "2026-08-16";
  recordSend(box, new Date("2026-08-17T10:00:00Z"));
  assert.equal(box.sent_today, 1);
  assert.equal(box.sent_today_date, "2026-08-17");
});

test("a batch spreads one email per mailbox instead of draining one", () => {
  // The reported bug: five emails left a single account back to back.
  const pool = [poolBox("a"), poolBox("b"), poolBox("c")];
  const now = new Date("2026-08-17T10:00:00Z");
  const used: string[] = [];

  for (let i = 0; i < 5; i += 1) {
    const picked = pickMailbox(pool, { now });
    if (!picked) break;
    used.push(picked.id);
    recordSend(picked, now);
  }

  // Three mailboxes, so three sends and then nothing until the gap elapses.
  assert.equal(used.length, 3);
  assert.deepEqual([...used].sort(), ["a", "b", "c"]);
});

test("without recording the send the same mailbox is chosen every time", () => {
  // Guards the regression directly: this is the old behaviour.
  const pool = [poolBox("a"), poolBox("b"), poolBox("c")];
  const now = new Date("2026-08-17T10:00:00Z");
  const first = pickMailbox(pool, { now })?.id;
  const second = pickMailbox(pool, { now })?.id;
  assert.equal(first, second);
});

test("once the gap has elapsed the mailbox is usable again", () => {
  const box = poolBox("a");
  recordSend(box, new Date("2026-08-17T10:00:00Z"));
  // max_gap_seconds is 7200, so three hours later is past any drawn gap.
  assert.equal(isEligible(box, { now: new Date("2026-08-17T13:00:00Z") }), true);
});


console.log("\nmailbox sent volume");

const VOLUME_NOW = new Date("2026-08-17T12:00:00Z");

function sentRow(
  mailbox: string,
  daysAgo: number,
  kind: string | null = "campaign",
): SentRow {
  return {
    mailbox_id: mailbox,
    sent_at: new Date(VOLUME_NOW.getTime() - daysAgo * 86_400_000).toISOString(),
    meta: kind === null ? null : { kind },
  };
}

function volumeFor(rows: SentRow[], mailbox: string) {
  const volume = summariseVolume(rows, VOLUME_NOW)[mailbox];
  assert.ok(volume, `no volume recorded for ${mailbox}`);
  // The windows are a parameter now, so the return type is keyed by any number.
  // Called without them it is exactly these three, which lets the assertions
  // below index it directly instead of guarding each one.
  return volume as Record<VolumeWindow, WindowCounts>;
}

test("windows nest — a recent send is in all three counts", () => {
  const volume = volumeFor([sentRow("a", 2)], "a");
  assert.equal(volume[7].outreach, 1);
  assert.equal(volume[14].outreach, 1);
  assert.equal(volume[30].outreach, 1);
});

test("an older send only reaches the wider windows", () => {
  const volume = volumeFor([sentRow("a", 10), sentRow("a", 20)], "a");
  assert.equal(volume[7].outreach, 0);
  assert.equal(volume[14].outreach, 1);
  assert.equal(volume[30].outreach, 2);
});

test("anything past the widest window is dropped", () => {
  const volume = summariseVolume([sentRow("a", MAX_VOLUME_WINDOW + 1)], VOLUME_NOW);
  assert.deepEqual(volume, {});
});

test("warmup is counted apart from real outreach", () => {
  const volume = volumeFor(
    [sentRow("a", 1, "warmup"), sentRow("a", 1, "campaign"), sentRow("a", 1, "manual")],
    "a",
  );
  assert.equal(volume[7].warmup, 1);
  // Manual sends are real mail to a real person, so they belong with outreach.
  assert.equal(volume[7].outreach, 2);
});

test("a row with no kind counts as outreach, never as warmup", () => {
  const volume = volumeFor([sentRow("a", 1, null)], "a");
  assert.equal(volume[7].outreach, 1);
  assert.equal(volume[7].warmup, 0);
});

test("mailboxes are kept separate", () => {
  const rows = [sentRow("a", 1), sentRow("b", 1), sentRow("b", 3)];
  assert.equal(volumeFor(rows, "a")[7].outreach, 1);
  assert.equal(volumeFor(rows, "b")[7].outreach, 2);
});

test("rows with no mailbox, no timestamp, or a junk timestamp are skipped", () => {
  const volume = summariseVolume(
    [
      { mailbox_id: null, sent_at: VOLUME_NOW.toISOString(), meta: null },
      { mailbox_id: "a", sent_at: null, meta: null },
      { mailbox_id: "a", sent_at: "not a date", meta: null },
    ],
    VOLUME_NOW,
  );
  assert.deepEqual(volume, {});
});

test("a future timestamp counts as just-sent rather than vanishing", () => {
  // Clock skew between the app and Postgres should not hide a send.
  assert.equal(volumeFor([sentRow("a", -1)], "a")[7].outreach, 1);
});

test("per-day average keeps one decimal", () => {
  assert.equal(perDay(3, 7), "0.4");
  assert.equal(perDay(0, 30), "0.0");
});

console.log("\ncampaign duplication");

test("the first copy is suffixed", () => {
  assert.equal(copyName("Outreach", ["Outreach"]), "Outreach (copy)");
});

test("a second copy is numbered instead of stacking suffixes", () => {
  assert.equal(
    copyName("Outreach", ["Outreach", "Outreach (copy)"]),
    "Outreach (copy 2)",
  );
});

test("duplicating a copy goes back to the root name", () => {
  assert.equal(
    copyName("Outreach (copy)", ["Outreach", "Outreach (copy)"]),
    "Outreach (copy 2)",
  );
  assert.equal(
    copyName("Outreach (copy 2)", ["Outreach", "Outreach (copy)", "Outreach (copy 2)"]),
    "Outreach (copy 3)",
  );
});

test("existing names are matched case-insensitively", () => {
  assert.equal(copyName("Outreach", ["outreach (COPY)"]), "Outreach (copy 2)");
});

test("a long name loses its tail, not its suffix", () => {
  const long = "x".repeat(200);
  const name = copyName(long, []);
  assert.ok(name.length <= 160);
  assert.ok(name.endsWith(" (copy)"));
});

test("an empty name still produces something selectable", () => {
  assert.equal(copyName("   ", []), "Campaign (copy)");
});

// ---------------------------------------------------------------------------
// Inbound poll scheduling
// ---------------------------------------------------------------------------

test("the first mailbox is always polled, however tight the budget", () => {
  assert.equal(
    canStartAnother({
      startedCount: 0,
      elapsedMs: 0,
      budgetMs: 1_000,
      estimateMs: 25_000,
    }),
    true,
  );
});

test("another mailbox starts while there is room to finish it", () => {
  assert.equal(
    canStartAnother({
      startedCount: 2,
      elapsedMs: 10_000,
      budgetMs: 45_000,
      estimateMs: 12_000,
    }),
    true,
  );
});

test("no mailbox is started that the budget cannot finish", () => {
  assert.equal(
    canStartAnother({
      startedCount: 4,
      elapsedMs: 26_000,
      budgetMs: 45_000,
      estimateMs: 25_000,
    }),
    false,
  );
});

test("a mailbox that lands exactly on the budget still starts", () => {
  assert.equal(
    canStartAnother({
      startedCount: 1,
      elapsedMs: 20_000,
      budgetMs: 45_000,
      estimateMs: 25_000,
    }),
    true,
  );
});

// ---------------------------------------------------------------------------
// Reading a publisher's quote out of their reply
// ---------------------------------------------------------------------------

const TYPICAL_REPLY = `Hi Haseeb,

Thanks for reaching out. Here is our price list:

General - $150
Business/Tech - $180
Health - $250
Casino, Gambling - $400
CBD - $350

DA: 45, DR: 52, Traffic: 25k monthly
Turnaround: 3-5 days
Do-follow links, maximum 2 links per post
Article should be minimum 1000 words. You can provide the content.
Payment via PayPal, 50% advance.

Best,
Sarah`;

test("a typical rate card yields every niche price", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  const prices = Object.fromEntries(quote.prices.map((row) => [row.niche, row.price]));

  assert.equal(prices.General, 150);
  assert.equal(prices.Business, 180);
  assert.equal(prices.Health, 250);
  assert.equal(prices.Casino, 400);
  assert.equal(prices.CBD, 350);
  assert.equal(quote.currency, "USD");
});

test("metrics and terms come off the same reply", () => {
  const quote = parseQuote(TYPICAL_REPLY);

  assert.equal(quote.da, 45);
  assert.equal(quote.dr, 52);
  assert.equal(quote.monthlyTraffic, 25_000);
  assert.equal(quote.tatDays, 5, "the far end of 3-5 days is the promise");
  assert.equal(quote.linkType, "dofollow");
  assert.equal(quote.maxLinks, 2);
  assert.equal(quote.wordCount, 1000);
  assert.equal(quote.contentBy, "us");
  assert.equal(quote.paymentMethod, "PayPal");
  assert.equal(quote.paymentTerms, "50% advance");
});

test("every value carries the line it was read from", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  assert.match(quote.evidence.da ?? "", /DA: 45/);
  assert.match(quote.evidence["price:Casino"] ?? "", /Casino/);
});

test("metrics are never mistaken for prices", () => {
  const quote = parseQuote(
    "DA 45\nDR 52\nSpam score 2\n1000 words\n3 days TAT\n2 links max",
  );
  assert.deepEqual(quote.prices, []);
  assert.equal(quote.da, 45);
  assert.equal(quote.spamScore, 2);
});

test("prices listed inline on one line are split apart", () => {
  const quote = parseQuote("Our rates: General $150, Casino $400, CBD $350");
  assert.equal(quote.prices.length, 3);
  assert.equal(quote.prices[1]?.niche, "Casino");
  assert.equal(quote.prices[1]?.price, 400);
});

test("a comma inside one price does not split that row", () => {
  const quote = parseQuote("Homepage link - $1,200");
  assert.equal(quote.prices.length, 1);
  assert.equal(quote.prices[0]?.price, 1200);
});

test("a listed pair of niches stays one price", () => {
  const quote = parseQuote("Casino, Gambling and Betting - $400");
  assert.equal(quote.prices.length, 1);
  assert.equal(quote.prices[0]?.niche, "Casino");
});

test("currencies other than dollars are read", () => {
  assert.equal(parseQuote("General - £120").currency, "GBP");
  assert.equal(parseQuote("General - 120 EUR").currency, "EUR");
  assert.equal(parseQuote("General - INR 8000").prices[0]?.price, 8000);
});

test("a bare number is a price only in a price-shaped row", () => {
  assert.equal(parseQuote("General - 150").prices[0]?.price, 150);
  assert.deepEqual(parseQuote("Turnaround - 3 days").prices, []);
});

test("hours and weeks become days", () => {
  assert.equal(parseQuote("Delivery within 48 hours").tatDays, 2);
  assert.equal(parseQuote("TAT: 2 weeks").tatDays, 14);
});

test("nofollow is not read as dofollow", () => {
  assert.equal(parseQuote("All links are no-follow.").linkType, "nofollow");
});

test("whoever writes the article is worked out from their side of it", () => {
  assert.equal(parseQuote("We will write the article ourselves.").contentBy, "publisher");
  assert.equal(parseQuote("You can send us your article.").contentBy, "us");
  assert.equal(
    parseQuote("We can write it, or you provide the content — either works.").contentBy,
    "either",
  );
});

test("the quoted email underneath is not parsed as their quote", () => {
  const quote = parseQuote(`Yes, $200 works for us.

On Mon, 17 Aug 2026 at 10:00, Haseeb wrote:
> We usually pay $50 for a guest post
> General - $50`);

  assert.equal(quote.prices.length, 1);
  assert.equal(quote.prices[0]?.price, 200);
});

test("quoted lines are dropped but a reply written below one is kept", () => {
  const stripped = stripQuotedReply("> their old line\nOur price is $300");
  assert.match(stripped, /Our price is \$300/);
});

test("an unrecognised niche falls back to General, never its own column", () => {
  assert.equal(canonicalNiche("Pet care"), "General");
  assert.equal(canonicalNiche("iGaming & Sportsbook"), "Casino");
  assert.equal(canonicalNiche("general business"), "Business");
});

test("a label naming two niches goes by the publisher's order", () => {
  assert.equal(canonicalNiche("Business/Tech"), "Business");
  assert.equal(canonicalNiche("Tech/Business"), "Tech");
});

test("a restricted niche sets the price wherever it appears in the label", () => {
  assert.equal(canonicalNiche("SEO for casinos"), "Casino");
  assert.equal(canonicalNiche("Health and CBD"), "CBD");
});

test("a sentence carrying a number is not a price row", () => {
  const quote = parseQuote(
    "General - £120\nWe can write the content for an extra £40.",
  );
  assert.equal(quote.prices.length, 1);
  assert.equal(quote.prices[0]?.niche, "General");
});

test("a niche that shares a name with a payment method is not the payment method", () => {
  const quote = parseQuote(
    "Crypto & Forex: £400\nGeneral: £120\nPayment: Wise or PayPal, 50% upfront.",
  );
  assert.equal(quote.paymentMethod, "Wise");
  assert.equal(quote.paymentTerms, "50% advance");
  assert.equal(quote.prices[0]?.niche, "Crypto");
});

test("crypto is still read as a payment method when they ask to be paid in it", () => {
  assert.equal(parseQuote("Payment in USDT only.").paymentMethod, "Crypto");
});

// A real reply from a bulk publisher, which looks nothing like a tidy rate
// card: a list of domains, then products and niches mixed in one column.
const BULK_REPLY = `Hello Below are the discounted prices of guest post for

||* charfen.co.uk [charfen.co.uk], ||* postplace.co.uk [postplace.co.uk], ||* okayuj.co.uk [okayuj.co.uk],

General 100
CBD 200
Adult 250
30 Days Footer Text Link 30
30 Days Banner 50
Link insertion 150

Let me know if you are interested.`;

test("a price list with no separators and no currency is read", () => {
  const prices = Object.fromEntries(
    parseQuote(BULK_REPLY).prices.map((row) => [row.niche, row.price]),
  );

  assert.equal(prices.General, 100);
  assert.equal(prices.CBD, 200);
  assert.equal(prices.Adult, 250);
  assert.equal(prices["Link insertion"], 150);
});

test("a product whose name starts with a number keeps it, canonicalized", () => {
  const prices = Object.fromEntries(
    parseQuote(BULK_REPLY).prices.map((row) => [row.niche, row.price]),
  );

  assert.equal(prices["Footer text link"], 30);
  assert.equal(prices["Banner"], 50);
});

test("the placement is the one they lead with, not a line item further down", () => {
  // "prices of guest post" opens the email; a link insertion is one row in it.
  assert.equal(parseQuote(BULK_REPLY).placementType, "guest post");
});

test("the same list with dashes reads identically", () => {
  const dashed = parseQuote(BULK_REPLY.replace(/^(\D[^\n]*?) (\d+)$/gm, "$1 - $2"));
  const prices = Object.fromEntries(dashed.prices.map((row) => [row.niche, row.price]));

  assert.equal(prices.General, 100);
  assert.equal(prices["Link insertion"], 150);
});

test("a metric label is never a price, even with the separator optional", () => {
  const quote = parseQuote(
    "DA 45\nDR 52\nSpam score 2\nTraffic 40000\nWord count 1000\nMax links 2",
  );
  assert.deepEqual(quote.prices, []);
  assert.equal(quote.monthlyTraffic, 40_000);
  assert.equal(quote.wordCount, 1000);
});

test("an email with no quote in it reports nothing found", () => {
  const quote = parseQuote("Thanks for your email, I will get back to you next week.");
  assert.equal(countFound(quote), 0);
});

test("empty input is safe", () => {
  const quote = parseQuote("");
  assert.equal(countFound(quote), 0);
  assert.deepEqual(quote.prices, []);
});

// ---------------------------------------------------------------------------
// Auto-capturing a reply onto a deal (fill-blanks-only merge)
// ---------------------------------------------------------------------------

console.log("\nauto-capture from replies");

test("a fresh deal takes every parsed field and price", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  const plan = planCapture(quote, {}); // no existing deal

  assert.equal(plan.isEmpty, false);
  assert.equal(plan.fields.tat_days, 5);
  assert.equal(plan.fields.da, 45);
  assert.equal(plan.fields.dr, 52);
  assert.equal(plan.fields.payment_method, "PayPal");
  assert.equal(plan.fields.max_links, 2);
  assert.equal(plan.currency, "USD");
  const niches = plan.newPrices.map((p) => p.niche).sort();
  assert.deepEqual(niches, ["Business", "CBD", "Casino", "General", "Health"]);
});

test("a value already on the deal is never overwritten", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  // The deal already has TAT and payment method set by a person.
  const plan = planCapture(quote, {
    tat_days: 2,
    payment_method: "Wise",
    existingNiches: ["General", "Casino"],
  });

  // Held fields are absent from the update, blank ones are filled.
  assert.equal(plan.fields.tat_days, undefined);
  assert.equal(plan.fields.payment_method, undefined);
  assert.equal(plan.fields.da, 45);
  assert.ok(!plan.filledKeys.includes("tat_days"));
  // Only niches not already priced are added.
  const niches = plan.newPrices.map((p) => p.niche).sort();
  assert.deepEqual(niches, ["Business", "CBD", "Health"]);
});

test("a reply with nothing recognisable plans no change", () => {
  const quote = parseQuote("Thanks, I'll think about it and revert next week.");
  const plan = planCapture(quote, {});
  assert.equal(plan.isEmpty, true);
  assert.equal(plan.filledKeys.length, 0);
  assert.equal(plan.newPrices.length, 0);
});

test("a reply that only repeats known facts plans no change", () => {
  const quote = parseQuote("General - $150\nDA: 45");
  const plan = planCapture(quote, {
    da: 45,
    existingNiches: ["General"],
  });
  assert.equal(plan.isEmpty, true);
});

test("the capture note carries the evidence line for each value", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  const plan = planCapture(quote, {});
  const note = buildCaptureNote(plan, quote, new Date("2026-09-10T00:00:00Z"));

  assert.ok(note.includes("Auto-captured from reply (2026-09-10)"));
  assert.ok(note.includes("Prices:"));
  assert.ok(note.includes("Casino"));
  assert.ok(note.includes("end auto-capture"));
});

test("re-capturing replaces the block, never stacking duplicates", () => {
  const quote = parseQuote(TYPICAL_REPLY);
  const plan = planCapture(quote, {});
  const first = mergeNote("My own note about this publisher.", buildCaptureNote(plan, quote));
  const second = mergeNote(first, buildCaptureNote(plan, quote));

  // The user's note survives, and there is exactly one auto block.
  assert.ok(second.startsWith("My own note about this publisher."));
  assert.equal(second.match(/Auto-captured from reply/g)?.length, 1);
  assert.equal(second.match(/end auto-capture/g)?.length, 1);
});

test("auto-capture is on by default and off only when set off", () => {
  assert.equal(autoCaptureEnabled(undefined), true);
  assert.equal(autoCaptureEnabled({}), true);
  assert.equal(autoCaptureEnabled({ deal_capture: true }), true);
  assert.equal(autoCaptureEnabled({ deal_capture: false }), false);
  assert.equal(autoCaptureEnabled({ deal_capture: "off" }), false);
  assert.equal(autoCaptureEnabled({ deal_capture: { enabled: false } }), false);
});

console.log("\nsignature and social icons");

const ICON_BASE = "https://crm.orankly.com";

test("no signature means nothing is appended", () => {
  const rendered = buildSignature({ signature: null });
  assert.equal(rendered.text, "");
  assert.equal(rendered.html, "");
});

test("whitespace is not a signature", () => {
  assert.equal(buildSignature({ signature: "   \n  " }).html, "");
});

test("the sign-off carries no icons of its own", () => {
  // They belong to the footer. A sign-off with its own icon row above an address
  // block with none is what read as two signatures.
  const rendered = buildSignature({ signature: "Best,\nHaseeb" });
  assert.ok(rendered.html.includes("Best,<br />Haseeb"));
  assert.ok(!rendered.html.includes("<img"));
  assert.ok(!rendered.text.includes("WhatsApp"));
});

test("a signature cannot inject markup into the email", () => {
  const rendered = buildSignature({
    signature: '<script>alert("x")</script> & "quoted"',
  });
  assert.ok(!rendered.html.includes("<script>"));
  assert.ok(rendered.html.includes("&lt;script&gt;"));
  assert.ok(rendered.html.includes("&amp;"));
});

test("a URL in the signature becomes a link", () => {
  const rendered = buildSignature({ signature: "Haseeb\nhttps://orankly.com" });
  assert.ok(rendered.html.includes('<a href="https://orankly.com"'));
});

test("all four icons render, in the order the website lists them", () => {
  const row = renderSocialRowHtml(SOCIAL_KEYS, ICON_BASE);
  const order = [...row.matchAll(/signature\/([a-z]+)\.png/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(order, ["whatsapp", "linkedin", "facebook", "instagram"]);
});

test("icon URLs are absolute — a mail client has no page to resolve against", () => {
  const row = renderSocialRowHtml(["whatsapp"], `${ICON_BASE}/`);
  assert.ok(row.includes(`src="${ICON_BASE}/signature/whatsapp.png"`));
  // A trailing slash on the base must not double up.
  assert.ok(!row.includes("//signature"));
});

test("every icon is a link with alt text, so blocked images still say what it is", () => {
  const row = renderSocialRowHtml(["linkedin"], ICON_BASE);
  assert.ok(row.includes('href="https://www.linkedin.com/company/orankly/"'));
  assert.ok(row.includes('alt="LinkedIn"'));
});

test("no icons means no empty table left behind", () => {
  assert.equal(renderSocialRowHtml([], ICON_BASE), "");
  assert.equal(renderSocialRowText([]), "");
});

test("the plain-text row names each network next to its link", () => {
  const row = renderSocialRowText(["whatsapp", "instagram"]);
  assert.ok(row.includes("WhatsApp: https://wa.me/12819694177"));
  assert.ok(
    row.includes("Instagram: https://www.instagram.com/webwarnerofficial/"),
  );
  assert.ok(!row.includes("LinkedIn"));
});

test("an unconfigured mailbox gets every icon", () => {
  assert.deepEqual(parseSocialKeys(null), [
    "whatsapp",
    "linkedin",
    "facebook",
    "instagram",
  ]);
  assert.deepEqual(parseSocialKeys({}), SOCIAL_KEYS);
});

test("an explicit empty list means the user switched them off", () => {
  assert.deepEqual(parseSocialKeys({ socials: [] }), []);
});

test("stored icons come back in website order, deduplicated, junk dropped", () => {
  assert.deepEqual(
    parseSocialKeys({
      socials: ["facebook", "whatsapp", "facebook", "myspace"],
    }),
    ["whatsapp", "facebook"],
  );
});

console.log("\nreport ranges");

// A Thursday in August, mid-afternoon UTC — so a range that ignores the time of
// day and one that does not give different answers.
const RANGE_NOW = new Date("2026-08-20T14:30:00.000Z");

test("a day range covers whole days, starting at midnight", () => {
  const range = resolveReportRange("30", RANGE_NOW);
  assert.equal(range.days, 30);
  assert.equal(range.bucket, "day");
  // 30 days counting today: 22 July through 20 August.
  assert.equal(range.since, "2026-07-22T00:00:00.000Z");
});

test("the shortest range is still seven whole days", () => {
  const range = resolveReportRange("7", RANGE_NOW);
  assert.equal(range.since, "2026-08-14T00:00:00.000Z");
});

test("long ranges switch the chart to weekly bars", () => {
  assert.equal(resolveReportRange("90", RANGE_NOW).bucket, "day");
  assert.equal(resolveReportRange("180", RANGE_NOW).bucket, "week");
  assert.equal(resolveReportRange("365", RANGE_NOW).bucket, "week");
  assert.equal(resolveReportRange("365", RANGE_NOW).bucketIsExplicit, false);
});

test("an explicit grouping always beats the automatic one", () => {
  // Including the awkward direction: daily bars over a year is an unreadable
  // chart, but a control that quietly ignores you is worse.
  assert.equal(resolveReportRange("365", RANGE_NOW, "day").bucket, "day");
  assert.equal(resolveReportRange("7", RANGE_NOW, "month").bucket, "month");
  assert.equal(resolveReportRange("7", RANGE_NOW, "month").bucketIsExplicit, true);
});

test("an unknown grouping in the URL falls back to the automatic one", () => {
  assert.equal(parseReportBucket("month"), "month");
  assert.equal(parseReportBucket("fortnight"), null);
  assert.equal(parseReportBucket(undefined), null);
  assert.equal(parseReportBucket(["day"]), null);
});

test("year to date runs from 1 January", () => {
  const range = resolveReportRange("ytd", RANGE_NOW);
  // 212 days to 31 July, plus 20 in August.
  assert.equal(range.days, 232);
  assert.equal(range.since, "2026-01-01T00:00:00.000Z");
  assert.equal(range.bucket, "week");
});

test("year to date on 1 January is one day, not an empty report", () => {
  const range = resolveReportRange("ytd", new Date("2026-01-01T09:00:00.000Z"));
  assert.equal(range.days, 1);
  assert.equal(range.since, "2026-01-01T00:00:00.000Z");
});

test("year to date counts the leap day", () => {
  const range = resolveReportRange("ytd", new Date("2028-03-01T00:00:00.000Z"));
  // 31 + 29 + 1.
  assert.equal(range.days, 61);
});

test("a range key from the URL is validated, never trusted", () => {
  assert.equal(parseReportRange("14"), "14");
  assert.equal(parseReportRange("ytd"), "ytd");
  assert.equal(parseReportRange("9999"), "30");
  assert.equal(parseReportRange(undefined), "30");
  assert.equal(parseReportRange(["7"]), "30");
});

console.log("\nreport series bucketing");

const SERIES_TODAY = new Date("2026-08-20T14:30:00.000Z");

test("a daily series is one point per day", () => {
  const series = buildSeries(
    7,
    { sent: [], replies: [], bounces: [] },
    "day",
    SERIES_TODAY,
  );
  assert.equal(series.length, 7);
  assert.equal(series[0]!.date, "2026-08-14");
  assert.equal(series[6]!.date, "2026-08-20");
  // Daily buckets report the same day both ends, so one tooltip format works.
  assert.equal(series[6]!.endDate, "2026-08-20");
  assert.equal(series[6]!.days, 1);
});

test("weekly buckets end today, not on a Monday", () => {
  const series = buildSeries(
    365,
    { sent: [], replies: [], bounces: [] },
    "week",
    SERIES_TODAY,
  );
  assert.equal(series.length, 53);
  assert.equal(series[52]!.endDate, "2026-08-20");
  assert.equal(series[52]!.days, 7);
  // The oldest bucket takes the remainder — 365 is not a whole number of weeks.
  assert.equal(series[0]!.days, 1);
});

test("monthly buckets follow the calendar, not 30-day blocks", () => {
  const series = buildSeries(
    120,
    { sent: [], replies: [], bounces: [] },
    "month",
    SERIES_TODAY,
  );
  // 120 days back from 20 August 2026 reaches into April.
  assert.equal(series.length, 5);
  assert.equal(series[0]!.date.slice(0, 7), "2026-04");
  assert.equal(series[4]!.date, "2026-08-01");
  assert.equal(series[4]!.endDate, "2026-08-20");
  // The current month is only as long as it has actually been.
  assert.equal(series[4]!.days, 20);
  // A month wholly inside the window is complete.
  assert.equal(series[2]!.days, 30); // June
  assert.equal(series[3]!.days, 31); // July
});

test("folding into months loses nothing", () => {
  const sent = [
    "2026-08-20T01:00:00Z",
    "2026-08-01T01:00:00Z",
    "2026-06-30T23:00:00Z",
    "2026-05-02T01:00:00Z",
  ];
  const daily = buildSeries(120, { sent, replies: [], bounces: [] }, "day", SERIES_TODAY);
  const monthly = buildSeries(120, { sent, replies: [], bounces: [] }, "month", SERIES_TODAY);
  assert.equal(totals(daily).sent, 4);
  assert.equal(totals(monthly).sent, totals(daily).sent);
  // And they land in the month they belong to, not the one next door.
  assert.equal(monthly.find((point) => point.date.startsWith("2026-06"))!.sent, 1);
  assert.equal(monthly.find((point) => point.date.startsWith("2026-08"))!.sent, 2);
});

test("folding into weeks loses nothing", () => {
  const sent = [
    "2026-08-20T01:00:00Z",
    "2026-08-19T01:00:00Z",
    "2026-06-01T01:00:00Z",
  ];
  const daily = buildSeries(
    180,
    { sent, replies: [], bounces: [] },
    "day",
    SERIES_TODAY,
  );
  const weekly = buildSeries(
    180,
    { sent, replies: [], bounces: [] },
    "week",
    SERIES_TODAY,
  );
  assert.equal(totals(daily).sent, 3);
  assert.equal(totals(weekly).sent, totals(daily).sent);
});

test("two sends on the same day land in the same weekly bucket", () => {
  const series = buildSeries(
    180,
    {
      sent: ["2026-08-20T01:00:00Z", "2026-08-20T23:00:00Z"],
      replies: [],
      bounces: [],
    },
    "week",
    SERIES_TODAY,
  );
  assert.equal(series[series.length - 1]!.sent, 2);
});

console.log("\nuncapped report series (counted in SQL, not by row length)");

test("densifyDaily fills gaps and matches the timestamp path", () => {
  // The same three sends, once as timestamps and once as per-day counts, must
  // produce the same chart — that is what proves report_series can replace the
  // row-tally without moving any number.
  const sent = ["2026-08-20T01:00:00Z", "2026-08-20T23:00:00Z", "2026-08-18T05:00:00Z"];
  const fromTimestamps = buildSeries(7, { sent, replies: [], bounces: [] }, "day", SERIES_TODAY);

  const counts = new Map([
    ["2026-08-20", { sent: 2, replies: 0, bounces: 0 }],
    ["2026-08-18", { sent: 1, replies: 0, bounces: 0 }],
  ]);
  const fromCounts = bucketSeries(densifyDaily(7, counts, SERIES_TODAY), "day");

  assert.deepEqual(
    fromCounts.map((point) => [point.date, point.sent]),
    fromTimestamps.map((point) => [point.date, point.sent]),
  );
  assert.equal(totals(fromCounts).sent, 3);
});

test("counted days survive folding into weeks", () => {
  const counts = new Map([
    ["2026-08-20", { sent: 120, replies: 4, bounces: 1 }],
    ["2026-08-19", { sent: 77, replies: 2, bounces: 0 }],
  ]);
  const weekly = bucketSeries(densifyDaily(14, counts, SERIES_TODAY), "week");
  assert.equal(totals(weekly).sent, 197);
  assert.equal(totals(weekly).replies, 6);
  assert.equal(totals(weekly).bounces, 1);
});

console.log("\nwarmup pacing gap");

test("warmup gaps spread the daily target across the 23-hour window", () => {
  // Dynamic pacing (owner decision 2026-10-03): gap = 23h / target ±10% jitter,
  // recomputed from each mailbox's current target every tick.
  const { minSeconds, maxSeconds } = warmupGapForTarget(10);
  assert.ok(minSeconds >= 60);
  assert.ok(maxSeconds > minSeconds);
  // At 10/day the gaps tile the 23h window, so the daily target stays reachable.
  const avgSeconds = (minSeconds + maxSeconds) / 2;
  assert.ok(Math.abs(avgSeconds * 10 - WARMUP_WINDOW_SECONDS) < 3600);
  // Higher target -> shorter gap; lower target -> longer gap.
  assert.ok(warmupGapForTarget(20).maxSeconds < maxSeconds);
  assert.ok(warmupGapForTarget(5).minSeconds > minSeconds);
});

console.log("\nhealth trend alerts");

test("a healthy, steady mailbox is not flagged", () => {
  const trend = healthTrend([
    { date: "2026-08-20", reputation_score: 92, bounce_rate: 0.01 },
    { date: "2026-08-19", reputation_score: 91, bounce_rate: 0.01 },
  ]);
  assert.equal(trend!.severity, "ok");
  assert.equal(trend!.delta, 1);
});

test("a sharp drop is an alert even from a high score", () => {
  const trend = healthTrend([
    { date: "2026-08-20", reputation_score: 84, bounce_rate: 0.02 },
    { date: "2026-08-19", reputation_score: 97, bounce_rate: 0.01 },
  ]);
  assert.equal(trend!.severity, "alert");
  assert.equal(trend!.delta, -13);
});

test("a low absolute score is an alert regardless of movement", () => {
  const trend = healthTrend([
    { date: "2026-08-20", reputation_score: 55, bounce_rate: 0.05 },
    { date: "2026-08-19", reputation_score: 55, bounce_rate: 0.05 },
  ]);
  assert.equal(trend!.severity, "alert");
});

test("decliningMailboxes surfaces the worst first and hides the healthy", () => {
  const ranked = decliningMailboxes([
    { mailboxId: "a", email: "a@x.com", trend: healthTrend([{ date: "d", reputation_score: 90, bounce_rate: 0 }])! },
    { mailboxId: "b", email: "b@x.com", trend: healthTrend([{ date: "d", reputation_score: 50, bounce_rate: 0 }])! },
    { mailboxId: "c", email: "c@x.com", trend: healthTrend([{ date: "d", reputation_score: 72, bounce_rate: 0 }])! },
  ]);
  assert.deepEqual(ranked.map((alert) => alert.mailboxId), ["b", "c"]);
});

console.log("\nmailbox volume over report windows");

test("the report windows reach three months back", () => {
  assert.deepEqual(
    REPORT_MAILBOX_WINDOWS.map((window) => window.days),
    [7, 14, 30, 60, 90],
  );
  assert.equal(MAX_REPORT_MAILBOX_WINDOW, 90);
});

test("a send from six weeks ago is in the 2- and 3-month counts only", () => {
  const windows = REPORT_MAILBOX_WINDOWS.map((window) => window.days);
  const volume = summariseVolume([sentRow("a", 42)], VOLUME_NOW, windows).a;
  assert.equal(countsFor(volume, 30).outreach, 0);
  assert.equal(countsFor(volume, 60).outreach, 1);
  assert.equal(countsFor(volume, 90).outreach, 1);
});

test("a window that was never computed reads as zero, not undefined", () => {
  const volume = summariseVolume([sentRow("a", 1)], VOLUME_NOW, [7]).a;
  assert.equal(countsFor(volume, 7).outreach, 1);
  assert.equal(countsFor(volume, 90).outreach, 0);
  assert.equal(countsFor(undefined, 7).warmup, 0);
});

console.log("\nthe closing block");

// The user's real sign-off, which is also what is in Settings as the sending
// postal address — pasting it into the mailbox signature as well is what put it
// on the email twice.
const FULL_SIGN_OFF = `Best Regards,
Team Orankly (Brand by Web Warner LTD)
Address: 275 New North Road, London, UK, N1 7AA
118 Vintage Park Blvd W, Houston, TX 77070, USA
Phone: +1 281 969 4177 | +44 7456 164477`;

const FOOTER_BASE = {
  workspaceId: "11111111-1111-1111-1111-111111111111",
  recipientEmail: "editor@example.com",
  postalAddress: FULL_SIGN_OFF,
};

test("the icons sit in the footer, between the address and the opt-out", () => {
  const html = buildFooterHtml({
    ...FOOTER_BASE,
    socials: SOCIAL_KEYS,
    baseUrl: ICON_BASE,
  });

  const address = html.indexOf("New North Road");
  const icon = html.indexOf("<img ");
  const optOut = html.indexOf("Unsubscribe");

  assert.ok(address >= 0 && icon >= 0 && optOut >= 0);
  assert.ok(address < icon, "address must come before the icons");
  assert.ok(icon < optOut, "icons must come before the opt-out");
  assert.equal([...html.matchAll(/<img /g)].length, 4);
});

test("the footer is one element, so a mail client cannot split the block", () => {
  const html = buildFooterHtml({
    ...FOOTER_BASE,
    socials: SOCIAL_KEYS,
    baseUrl: ICON_BASE,
  });
  assert.equal([...html.matchAll(/border-top/g)].length, 1);
  assert.ok(html.startsWith("<div"));
  assert.ok(html.endsWith("</div>"));
});

test("the address and the opt-out survive with no icons selected", () => {
  const html = buildFooterHtml({ ...FOOTER_BASE, socials: [], baseUrl: ICON_BASE });
  assert.ok(html.includes("New North Road"));
  assert.ok(html.includes("Unsubscribe"));
  assert.ok(!html.includes("<img"));
});

test("icons are skipped rather than broken when no base URL is given", () => {
  const html = buildFooterHtml({ ...FOOTER_BASE, socials: SOCIAL_KEYS });
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("Unsubscribe"));
});

test("the text part lists the address, then the links, then the opt-out", () => {
  const text = buildFooterText({ ...FOOTER_BASE, socials: SOCIAL_KEYS });
  const address = text.indexOf("New North Road");
  const link = text.indexOf("WhatsApp: https://wa.me/");
  const optOut = text.indexOf("Unsubscribe: http");

  assert.ok(address < link);
  assert.ok(link < optOut);
  // No stranded blank runs where a section is absent.
  assert.ok(!buildFooterText({ ...FOOTER_BASE, socials: [] }).includes("\n\n\n"));
});

test("a sign-off that only repeats the address is recognised", () => {
  assert.equal(signatureCarriesAddress(FULL_SIGN_OFF, FULL_SIGN_OFF), true);
});

test("the address is recognised however the whitespace and case fall", () => {
  assert.equal(
    signatureCarriesAddress(
      FULL_SIGN_OFF,
      "275 New   North Road,\nLONDON, uk, n1  7aa",
    ),
    true,
  );
});

test("a personal sign-off is kept — it is not a duplicate of anything", () => {
  assert.equal(signatureCarriesAddress("Best,\nHaseeb", FULL_SIGN_OFF), false);
});

test("no signature is not a duplicate either", () => {
  assert.equal(signatureCarriesAddress(null, FULL_SIGN_OFF), false);
  assert.equal(signatureCarriesAddress("", FULL_SIGN_OFF), false);
  assert.equal(signatureCarriesAddress("   ", FULL_SIGN_OFF), false);
});

test("an address too short to be one is never matched by chance", () => {
  // "UK" and "London" both appear in the sign-off, and prove nothing.
  assert.equal(signatureCarriesAddress(FULL_SIGN_OFF, "UK"), false);
  assert.equal(signatureCarriesAddress(FULL_SIGN_OFF, "London"), false);
});

test("the whole email ends with one block, not two", () => {
  // What the send path assembles: body, sign-off (suppressed here because it
  // only repeats the address), then the closing block.
  const signature = buildSignature({
    signature: signatureCarriesAddress(FULL_SIGN_OFF, FULL_SIGN_OFF)
      ? null
      : FULL_SIGN_OFF,
  });
  const email =
    textToHtml("Hi Sarah,\n\nWould you consider a guest contribution?") +
    signature.html +
    buildFooterHtml({ ...FOOTER_BASE, socials: SOCIAL_KEYS, baseUrl: ICON_BASE });

  assert.equal(email.split("Best Regards").length - 1, 1);
  assert.equal(email.split("New North Road").length - 1, 1);
  assert.equal([...email.matchAll(/<img /g)].length, 4);
  assert.equal([...email.matchAll(/Unsubscribe/g)].length, 1);
});

test("a personal sign-off still prints above the closing block", () => {
  const signature = buildSignature({
    signature: signatureCarriesAddress("Best,\nHaseeb", FULL_SIGN_OFF)
      ? null
      : "Best,\nHaseeb",
  });
  const email =
    signature.html +
    buildFooterHtml({ ...FOOTER_BASE, socials: SOCIAL_KEYS, baseUrl: ICON_BASE });

  assert.ok(email.indexOf("Haseeb") < email.indexOf("New North Road"));
  assert.equal([...email.matchAll(/<img /g)].length, 4);
});

test("a warmup email ends with exactly the block a real send ends with", () => {
  // The whole point of the change: the mailbox is warmed on the same shape of
  // message it will later send for real. Assembled through the same functions
  // the send path uses, with the same inputs, so "the same" is checked rather
  // than assumed.
  const closing = (body: string) =>
    textToHtml(body) +
    buildSignature({
      signature: signatureCarriesAddress(FULL_SIGN_OFF, FULL_SIGN_OFF)
        ? null
        : FULL_SIGN_OFF,
    }).html +
    buildFooterHtml({ ...FOOTER_BASE, socials: SOCIAL_KEYS, baseUrl: ICON_BASE });

  const outreach = closing("Would you consider a guest contribution?");
  const warmup = closing(warmupMessage(seededDraw(7)).body);

  const tail = (email: string) => email.slice(email.indexOf("<div style=\"margin-top:24px"));
  assert.equal(tail(warmup), tail(outreach));

  // And the parts that matter, spelled out, so a failure says which one went.
  assert.ok(warmup.includes("New North Road"));
  assert.equal([...warmup.matchAll(/<img /g)].length, 4);
  assert.equal([...warmup.matchAll(/Unsubscribe/g)].length, 1);
  // One closing block, not the sign-off twice — the bug this ordering exists
  // to prevent, now that warmup goes through it too.
  assert.equal(warmup.split("Best Regards").length - 1, 1);
});


console.log("\npasted contacts: both halves in one cell");

test("a combined cell splits into a website and an address", () => {
  // The format the user actually has to hand. Before this, the whole string
  // parsed as one URL — new URL() reads everything before the @ as userinfo, so
  // "facebook.com,info@facebook.com" was a valid URL with host facebook.com and
  // the address swallowed into the credentials.
  const result = pairImportColumns("facebook.com,info@facebook.com", "");

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]!.email, "info@facebook.com");
  assert.equal(result.rows[0]!.website, "https://facebook.com/");
  assert.equal(result.rows[0]!.domain, "facebook.com");
  assert.equal(result.skipped.length, 0);
  // Not queued as a bare website as well — it belongs to a contact now.
  assert.equal(result.websitesOnly.length, 0);
});

test("a combined cell works in the email box too, and either way round", () => {
  for (const [sites, mails] of [
    ["", "facebook.com,info@facebook.com"],
    ["", "info@facebook.com,facebook.com"],
    ["facebook.com,info@facebook.com", ""],
  ] as const) {
    const result = pairImportColumns(sites, mails);
    assert.equal(result.rows.length, 1, `${sites} | ${mails}`);
    assert.equal(result.rows[0]!.email, "info@facebook.com");
    assert.equal(result.rows[0]!.website, "https://facebook.com/");
  }
});

test("two clean columns still pair row by row", () => {
  const result = pairImportColumns(
    "one.com\ntwo.com\nthree.com",
    "a@one.com\nb@two.com\nc@three.com",
  );
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[1]!.website, "https://two.com/");
  assert.equal(result.rows[1]!.email, "b@two.com");
});

test("a blank cell in the middle still shifts nothing", () => {
  const result = pairImportColumns("one.com\n\nthree.com", "a@one.com\n\nc@three.com");
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[1]!.website, "https://three.com/");
  assert.equal(result.rows[1]!.email, "c@three.com");
});

test("a website in the email column is not reported as a broken address", () => {
  const result = pairImportColumns("", "three.com");
  assert.equal(result.rows.length, 0);
  assert.deepEqual(result.websitesOnly, ["https://three.com/"]);
  assert.equal(result.skipped.length, 0);
});

test("mixed rows: combined, paired, email-only, site-only", () => {
  const result = pairImportColumns(
    "facebook.com,info@facebook.com\ntwo.com\n\nfour.com",
    "\nb@two.com\nc@nowhere.com\n",
  );
  assert.deepEqual(
    result.rows.map((row) => row.email),
    ["info@facebook.com", "b@two.com", "c@nowhere.com"],
  );
  assert.deepEqual(result.websitesOnly, ["https://four.com/"]);
});

console.log("\ncampaign exclusions");

test("exclusions are counted per campaign, biggest first", () => {
  const summary = summariseByCampaign([
    [{ campaignId: "a", campaignName: "First Campaign", status: "active" }],
    [{ campaignId: "a", campaignName: "First Campaign", status: "completed" }],
    [{ campaignId: "b", campaignName: "Outreach Q3", status: "pending" }],
    [{ campaignId: "a", campaignName: "First Campaign", status: "pending" }],
  ]);
  assert.deepEqual(summary, [
    { campaign: "First Campaign", count: 3 },
    { campaign: "Outreach Q3", count: 1 },
  ]);
});

test("a contact in two campaigns counts once for each", () => {
  const summary = summariseByCampaign([
    [
      { campaignId: "a", campaignName: "A", status: "completed" },
      { campaignId: "b", campaignName: "B", status: "active" },
    ],
  ]);
  assert.deepEqual(summary, [
    { campaign: "A", count: 1 },
    { campaign: "B", count: 1 },
  ]);
});

test("the sentence names the campaigns", () => {
  assert.equal(
    describeExclusions([
      { campaign: "First Campaign", count: 12 },
      { campaign: "Outreach Q3", count: 3 },
    ]),
    "12 in First Campaign, 3 in Outreach Q3",
  );
  assert.equal(describeExclusions([]), "");
});

test("a long list of campaigns is summarised, not truncated silently", () => {
  const many = ["A", "B", "C", "D", "E", "F"].map((campaign, index) => ({
    campaign,
    count: 6 - index,
  }));
  const text = describeExclusions(many, 4);
  assert.ok(text.includes("6 in A"));
  assert.ok(text.endsWith("and 2 other campaigns"));
});

test("the two exclusion counts add up rather than replacing each other", () => {
  // The filtered path drops used contacts before enrolment sees them, and
  // enrolment drops any that slipped through by id. Both have to be reported.
  assert.deepEqual(
    mergeSummaries(
      [{ campaign: "First Campaign", count: 2 }],
      [
        { campaign: "First Campaign", count: 5 },
        { campaign: "Outreach Q3", count: 1 },
      ],
    ),
    [
      { campaign: "First Campaign", count: 7 },
      { campaign: "Outreach Q3", count: 1 },
    ],
  );
});

console.log("\nsent today");

test("today is the UTC date, the same boundary the daily limit resets on", () => {
  const now = new Date("2026-08-21T02:00:00Z");
  const volume = summariseVolume(
    [
      // 23:00 the previous UTC day — two hours ago, and not today.
      { mailbox_id: "a", sent_at: "2026-08-20T23:00:00Z", meta: { kind: "campaign" } },
      { mailbox_id: "a", sent_at: "2026-08-21T00:30:00Z", meta: { kind: "warmup" } },
      { mailbox_id: "a", sent_at: "2026-08-21T01:00:00Z", meta: { kind: "campaign" } },
    ],
    now,
  ).a;

  const today = countsForKey(volume, TODAY_KEY);
  assert.equal(today.warmup, 1);
  assert.equal(today.outreach, 1);
  // The same three sends are all inside the 7-day window.
  assert.equal(countsForKey(volume, 7).outreach, 2);
  assert.equal(countsForKey(volume, 7).warmup, 1);
});

test("a mailbox that has sent nothing today reads zero, not undefined", () => {
  const volume = summariseVolume(
    [{ mailbox_id: "a", sent_at: "2026-08-14T10:00:00Z", meta: null }],
    new Date("2026-08-21T02:00:00Z"),
  ).a;
  assert.deepEqual(countsForKey(volume, TODAY_KEY), { outreach: 0, warmup: 0 });
  assert.equal(countsForKey(undefined, TODAY_KEY).outreach, 0);
});

console.log("\nopen and click tracking");

test("an open is signed, and a tampered id does not verify", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const html = openPixelHtml("https://crm.example.com", id);
  const signature = /[?&]s=([^"&]+)/.exec(html)![1]!;

  assert.ok(verifyOpen(id, signature));
  assert.ok(!verifyOpen("22222222-2222-4222-8222-222222222222", signature));
  assert.ok(!verifyOpen(id, "not-a-signature"));
  // A 1x1 that cannot move the layout, whatever the client does with CSS.
  assert.ok(html.includes('width="1"') && html.includes('height="1"'));
});

test("a click signs the destination as well, so this is not an open redirect", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const url = clickThroughUrl("https://crm.example.com", id, "https://publisher.com/rates");
  const params = new URL(url).searchParams;

  const target = decodeClickTarget(params.get("u")!);
  assert.equal(target, "https://publisher.com/rates");
  assert.ok(verifyClick(id, target!, params.get("s")!));

  // The signature belongs to that one destination.
  assert.ok(!verifyClick(id, "https://evil.example/phish", params.get("s")!));
});

test("only http(s) destinations are accepted", () => {
  const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");
  assert.equal(decodeClickTarget(encode("https://a.com/x")), "https://a.com/x");
  assert.equal(decodeClickTarget(encode("javascript:alert(1)")), null);
  assert.equal(decodeClickTarget(encode("file:///etc/passwd")), null);
  assert.equal(decodeClickTarget("not base64 at all !!"), null);
});

test("links are rewritten, but never our own", () => {
  const base = "https://crm.example.com";
  const id = "11111111-1111-4111-8111-111111111111";
  const html = rewriteLinks(
    `<a href="https://publisher.com/rates">rates</a>` +
      `<a href="${base}/api/unsubscribe?w=1">Unsubscribe</a>` +
      `<a href="mailto:editor@publisher.com">mail</a>`,
    id,
    base,
  );

  assert.ok(html.includes(`${base}/api/track/click?m=${id}`));
  // The one-click unsubscribe has to stay exactly what the header promises.
  assert.ok(html.includes(`href="${base}/api/unsubscribe?w=1"`));
  assert.ok(html.includes('href="mailto:editor@publisher.com"'));
});

test("the first open is never overwritten by a later one", () => {
  let meta: Record<string, unknown> = { kind: "campaign" };
  meta = recordEvent(meta, "open", "2026-08-20T10:00:00Z");
  meta = recordEvent(meta, "open", "2026-08-21T09:00:00Z");

  const summary = readTracking(meta)!;
  assert.equal(summary.opens, 2);
  assert.equal(summary.firstOpenAt, "2026-08-20T10:00:00Z");
  assert.equal(summary.lastOpenAt, "2026-08-21T09:00:00Z");
  // Untouched alongside it.
  assert.equal(meta.kind, "campaign");
});

test("a click implies an open, and remembers which link", () => {
  // Images off is normal. "Clicked but never opened" would read as a bug.
  const meta = recordEvent({}, "click", "2026-08-21T09:00:00Z", "https://publisher.com/rates");
  const summary = readTracking(meta)!;

  assert.equal(summary.clicks, 1);
  assert.equal(summary.opens, 1);
  assert.equal(summary.firstOpenAt, "2026-08-21T09:00:00Z");
  assert.deepEqual(summary.links, [{ url: "https://publisher.com/rates", count: 1 }]);
});

test("never tracked and never opened do not read the same", () => {
  // No record at all: we do not know. A record with zero opens: they did not.
  assert.equal(readTracking({ kind: "campaign" }), null);
  assert.equal(readTracking(null), null);

  const sent = readTracking({ tracking: { mode: "opens_and_clicks" } })!;
  assert.equal(sent.opens, 0);
  assert.equal(sent.tracked, true);
  assert.equal(describeTracking(sent), "Not opened yet");

  const untracked = readTracking({ tracking: { mode: "off" } })!;
  assert.equal(untracked.tracked, false);
  assert.equal(describeTracking(untracked), "Not tracked");
});

test("the timeline line reads as a sentence", () => {
  let meta = recordEvent({ tracking: { mode: "opens_and_clicks" } }, "open", "2026-08-20T10:00:00Z");
  meta = recordEvent(meta, "click", "2026-08-20T11:00:00Z", "https://publisher.com");
  assert.equal(
    describeTracking(readTracking(meta), (iso) => iso.slice(0, 10)),
    "Opened once · first 2026-08-20 · 1 click",
  );
});

test("a roll-up sums the opens and keeps the earliest first-open", () => {
  const step1 = readTracking(
    recordEvent({ tracking: { mode: "opens" } }, "open", "2026-08-20T10:00:00Z"),
  );
  const step2 = readTracking({ tracking: { mode: "opens" } });
  const step3 = readTracking(
    recordEvent(
      recordEvent({ tracking: { mode: "opens" } }, "open", "2026-08-21T08:00:00Z"),
      "open",
      "2026-08-21T09:00:00Z",
    ),
  );

  const rolled = rollUpTracking([step1, step2, step3, null]);
  assert.equal(rolled.tracked, 3);
  assert.equal(rolled.opens, 3);
  assert.equal(rolled.openedAny, true);
  assert.equal(rolled.clickedAny, false);
  assert.equal(rolled.firstOpenAt, "2026-08-20T10:00:00Z");
  assert.equal(rolled.lastOpenAt, "2026-08-21T09:00:00Z");
});

test("an untracked send is left out of the roll-up entirely", () => {
  const off = readTracking({ tracking: { mode: "off" } });
  const rolled = rollUpTracking([off]);
  assert.equal(rolled.tracked, 0);
  assert.equal(rolled.opens, 0);
});

test("the workspace setting falls back rather than switching tracking off", () => {
  assert.equal(resolveTrackingMode(null), DEFAULT_TRACKING_MODE);
  assert.equal(resolveTrackingMode({}), DEFAULT_TRACKING_MODE);
  assert.equal(resolveTrackingMode({ tracking: "nonsense" }), DEFAULT_TRACKING_MODE);
  assert.equal(resolveTrackingMode({ tracking: "off" }), "off");
  assert.equal(resolveTrackingMode({ tracking: "opens" }), "opens");
});

console.log("\nemail verification engine");

function signals(overrides: Partial<Signals>): Signals {
  return {
    email: "jane@example.com",
    username: "jane",
    domain: "example.com",
    validSyntax: true,
    disposable: false,
    role: false,
    free: false,
    mxRecords: ["mx.example.com"],
    mxLookupFailed: false,
    gibberish: false,
    trapDomain: false,
    didYouMean: null,
    smtp: null,
    ...overrides,
  };
}

test("bad syntax is invalid_syntax and never sendable", () => {
  const v = deriveVerdict(signals({ validSyntax: false }));
  assert.equal(v.status, "invalid_syntax");
  assert.equal(isSendableStatus(v.status), false);
  assert.equal(isUndeliverableStatus(v.status), true);
});

test("a known trap domain is spamtrap", () => {
  assert.equal(deriveVerdict(signals({ trapDomain: true })).status, "spamtrap");
});

test("disposable beats a good MX", () => {
  assert.equal(deriveVerdict(signals({ disposable: true })).status, "disposable");
});

test("no MX records (a real lookup, no records) is no_mx", () => {
  assert.equal(
    deriveVerdict(signals({ mxRecords: [], mxLookupFailed: false })).status,
    "no_mx",
  );
});

test("a transient MX lookup failure is unknown, never no_mx — good contacts are not deleted", () => {
  const v = deriveVerdict(signals({ mxRecords: [], mxLookupFailed: true }));
  assert.equal(v.status, "unknown");
  assert.equal(isUndeliverableStatus(v.status), false);
});

test("quick check with a clean domain is valid and sendable, and asks for a power check", () => {
  const v = deriveVerdict(signals({}));
  assert.equal(v.status, "valid");
  assert.equal(v.deliverable, null); // not confirmed until power mode
  assert.equal(isSendableStatus(v.status), true);
});

test("a role address on a clean domain is role_account, still sendable", () => {
  assert.equal(deriveVerdict(signals({ role: true })).status, "role_account");
});

test("gibberish local part on a real domain is held as unknown, not deleted", () => {
  const v = deriveVerdict(signals({ gibberish: true }));
  assert.equal(v.status, "unknown");
  assert.equal(isSendableStatus(v.status), false);
  assert.equal(isUndeliverableStatus(v.status), false); // never auto-removed
});

test("power: SMTP accept becomes safe and deliverable", () => {
  const v = deriveVerdict(
    signals({
      smtp: {
        connected: true,
        accepted: true,
        catchAll: false,
        rejected: false,
        inboxFull: false,
        disabled: false,
        code: 250,
        detail: "",
      },
    }),
  );
  assert.equal(v.status, "safe");
  assert.equal(v.deliverable, true);
});

test("power: catch-all is sendable (won't bounce) but unconfirmed", () => {
  const v = deriveVerdict(
    signals({
      smtp: {
        connected: true,
        accepted: true,
        catchAll: true,
        rejected: false,
        inboxFull: false,
        disabled: false,
        code: 250,
        detail: "",
      },
    }),
  );
  assert.equal(v.status, "catch_all");
  assert.equal(isSendableStatus(v.status), true);
});

test("power: a 5xx rejection is invalid and gets removed", () => {
  const v = deriveVerdict(
    signals({
      smtp: {
        connected: true,
        accepted: false,
        catchAll: false,
        rejected: true,
        inboxFull: false,
        disabled: false,
        code: 550,
        detail: "",
      },
    }),
  );
  assert.equal(v.status, "invalid");
  assert.equal(isUndeliverableStatus(v.status), true);
});

test("power: a blocked/timed-out SMTP step keeps the quick verdict, never invalid", () => {
  const v = deriveVerdict(
    signals({
      smtp: {
        connected: false,
        accepted: false,
        catchAll: false,
        rejected: false,
        inboxFull: false,
        disabled: false,
        code: null,
        detail: "smtp timeout",
      },
    }),
  );
  // Port 25 blocked (e.g. on Vercel) must not write off a good address.
  assert.equal(v.status, "valid");
});

test("typo distance and domain suggestion", () => {
  assert.equal(editDistance("gmial.com", "gmail.com"), 2);
  assert.equal(suggestDomain("gmial.com"), "gmail.com");
  assert.equal(suggestDomain("hotmial.com"), "hotmail.com");
  assert.equal(suggestDomain("gmail.com"), null); // already correct
  assert.equal(suggestDomain("some-real-company.co"), null); // not a typo of a consumer domain
});

test("gibberish detection is lenient with real local parts", () => {
  assert.equal(isGibberishLocalPart("info"), false);
  assert.equal(isGibberishLocalPart("jane.smith"), false);
  assert.equal(isGibberishLocalPart("sales.team2024"), false);
  assert.equal(isGibberishLocalPart("x7f9qz2kwptbvhr"), true);
});

test("free-provider and trap-domain lookups", () => {
  assert.equal(isFreeEmailDomain("gmail.com"), true);
  assert.equal(isFreeEmailDomain("acme-corp.com"), false);
  assert.equal(isKnownTrapDomain("spamtrap.com"), true);
  assert.equal(isKnownTrapDomain("gmail.com"), false);
});

console.log("\nsend priority (§2 follow-ups beat first-touch)");

const pc = (id: string, campaign_id: string, current_step: number, next_send_at: string | null) => ({
  id,
  campaign_id,
  current_step,
  next_send_at,
});

test("current_step maps to the right tier", () => {
  assert.equal(sendTier(0), 2); // next send is step 1 — first touch
  assert.equal(sendTier(1), 1); // next send is step 2 — follow-up
  assert.equal(sendTier(5), 1);
});

test("every follow-up sends before any first-touch, across campaigns", () => {
  const rows = [
    pc("b1", "B", 0, "2026-08-01T00:00:00Z"), // B step-1, oldest of all
    pc("a2", "A", 2, "2026-08-05T00:00:00Z"), // A follow-up
    pc("b2", "B", 0, "2026-08-02T00:00:00Z"),
    pc("a1", "A", 1, "2026-08-06T00:00:00Z"), // A follow-up
  ];
  const order = orderByPriority(rows).map((r) => r.id);
  // Follow-ups (a1/a2) first even though B's first-touch is older.
  assert.deepEqual(order.slice(0, 2).sort(), ["a1", "a2"]);
  assert.deepEqual(order.slice(2).sort(), ["b1", "b2"]);
});

test("the spec scenario: 20 follow-ups drain before B's step-1s", () => {
  const followups = Array.from({ length: 20 }, (_, i) =>
    pc(`f${i}`, "A", 2, `2026-08-01T00:${String(i).padStart(2, "0")}:00Z`),
  );
  const newOnes = Array.from({ length: 100 }, (_, i) =>
    pc(`n${i}`, "B", 0, `2026-08-02T00:${String(i % 60).padStart(2, "0")}:00Z`),
  );
  const order = orderByPriority([...newOnes, ...followups]);
  // With a cap of 50, the first 50 processed are all 20 follow-ups then 30 new.
  const first50 = order.slice(0, 50);
  assert.equal(first50.filter((r) => r.campaign_id === "A").length, 20);
  assert.equal(first50.filter((r) => r.campaign_id === "B").length, 30);
});

test("round-robin: a big campaign cannot starve a small one within a tier", () => {
  const big = Array.from({ length: 10 }, (_, i) =>
    pc(`big${i}`, "BIG", 0, `2026-08-01T00:0${i}:00Z`),
  );
  const small = [pc("small0", "SMALL", 0, "2026-08-01T00:05:00Z")];
  const order = orderByPriority([...big, ...small]).map((r) => r.campaign_id);
  // SMALL's single contact must appear within the first two slots, not last.
  assert.ok(order.indexOf("SMALL") <= 1);
});

test("a null next_send_at is treated as overdue, not last", () => {
  const rows = [
    pc("later", "A", 1, "2026-08-10T00:00:00Z"),
    pc("nownull", "A", 1, null),
  ];
  assert.deepEqual(orderByPriority(rows).map((r) => r.id), ["nownull", "later"]);
});

console.log("\nblocker reasons (§4 why isn't this sending)");

// A window open 09:00–17:00 Mon–Fri UTC, and two instants inside/outside it.
const bWindow = resolveWindow({
  send_window_start: 9,
  send_window_end: 17,
  send_days: [1, 2, 3, 4, 5],
  timezone: "UTC",
});
const inHours = new Date("2026-08-04T12:00:00Z"); // Tuesday noon
const offHours = new Date("2026-08-04T03:00:00Z"); // Tuesday 3am

const baseBlocker = (over: Partial<BlockerInput> = {}): BlockerInput => ({
  status: "active",
  currentStep: 1,
  nextSendAt: "2026-08-04T11:00:00Z", // past → due
  lastError: null,
  pausedReason: null,
  validationStatus: "valid",
  suppressed: false,
  campaignStatus: "active",
  hasSequenceStep: true,
  hasActiveMailbox: true,
  now: inHours,
  window: bWindow,
  ...over,
});

test("a due, in-window, valid contact has no blocker", () => {
  assert.equal(blockerReason(baseBlocker()), null);
});

test("resolved statuses are not treated as blocked", () => {
  for (const status of ["replied", "completed", "unsubscribed", "bounced"]) {
    assert.equal(blockerReason(baseBlocker({ status })), null);
  }
});

test("suppression outranks every other reason", () => {
  const b = blockerReason(
    baseBlocker({ suppressed: true, campaignStatus: "paused", now: offHours }),
  );
  assert.equal(b?.code, "suppressed");
});

test("a paused campaign explains itself", () => {
  assert.equal(blockerReason(baseBlocker({ campaignStatus: "paused" }))?.code, "campaign_inactive");
});

test("a future next_send_at reads as scheduled, not stuck", () => {
  assert.equal(
    blockerReason(baseBlocker({ nextSendAt: "2026-09-01T12:00:00Z" }))?.code,
    "scheduled",
  );
});

test("outside the window is named, and only when otherwise sendable", () => {
  // Due (next_send_at already passed) but the clock is at 3am — a future
  // next_send_at would read as "scheduled" first, which is the correct order.
  const b = blockerReason(
    baseBlocker({ now: offHours, nextSendAt: "2026-08-04T02:00:00Z" }),
  );
  assert.equal(b?.code, "outside_window");
});

test("no mailbox and missing step are caught", () => {
  assert.equal(blockerReason(baseBlocker({ hasActiveMailbox: false }))?.code, "no_mailbox");
  assert.equal(blockerReason(baseBlocker({ hasSequenceStep: false }))?.code, "no_step");
});

test("a failed enrolment surfaces its error", () => {
  const b = blockerReason(baseBlocker({ status: "failed", lastError: "SMTP 550" }));
  assert.equal(b?.code, "failed");
  assert.ok(b?.reason.includes("SMTP 550"));
});

console.log("\ncampaign cleanup + contact archive (§8)");

test("cleanup clears bounced and failed by default, nothing live", () => {
  const s = cleanupStatuses();
  assert.deepEqual(s, ["bounced", "failed"]);
  assert.ok(!s.includes("active" as never));
  assert.ok(!s.includes("pending" as never));
});

test("the finished toggle adds completed and opted-out", () => {
  assert.deepEqual(cleanupStatuses({ finished: true }), [
    "bounced",
    "failed",
    "completed",
    "unsubscribed",
  ]);
});

test("isCleanable only accepts dead-end statuses", () => {
  for (const ok of ["bounced", "failed", "completed", "unsubscribed"]) {
    assert.equal(isCleanable(ok), true, ok);
  }
  for (const live of ["pending", "active", "replied", "paused", "nonsense"]) {
    assert.equal(isCleanable(live), false, live);
  }
});

test("archive view parses to the working set unless told otherwise", () => {
  assert.equal(parseArchiveView(undefined), "active");
  assert.equal(parseArchiveView(""), "active");
  assert.equal(parseArchiveView("garbage"), "active");
  assert.equal(parseArchiveView("archived"), "archived");
  assert.equal(parseArchiveView("all"), "all");
});

console.log("\ncrawler hardening (§7)");

test("blocks loopback, private, link-local and internal hosts", () => {
  for (const bad of [
    "localhost",
    "foo.local",
    "svc.internal",
    "box.lan",
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1", // CGNAT
    "0.0.0.0",
    "::1",
    "[::1]",
    "fe80::1",
    "fd00::1",
  ]) {
    assert.equal(isBlockedHost(bad), true, bad);
  }
});

test("allows real public hosts", () => {
  for (const ok of ["example.com", "blog.example.co.uk", "8.8.8.8", "172.15.0.1", "172.32.0.1"]) {
    assert.equal(isBlockedHost(ok), false, ok);
  }
});

test("crawlableUrl rejects non-http schemes and internal hosts", () => {
  assert.equal(crawlableUrl("ftp://example.com").ok, false);
  assert.equal(crawlableUrl("file:///etc/passwd").ok, false);
  assert.equal(crawlableUrl("http://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(crawlableUrl("not a url").ok, false);
  const good = crawlableUrl("https://example.com/contact");
  assert.equal(good.ok, true);
});

test("retriable statuses are the transient ones only", () => {
  for (const s of [408, 429, 500, 502, 503, 504]) assert.equal(isRetriableStatus(s), true, String(s));
  for (const s of [200, 301, 400, 403, 404, 410]) assert.equal(isRetriableStatus(s), false, String(s));
});

test("Retry-After parses seconds and HTTP dates, and back-off honours it", () => {
  assert.equal(parseRetryAfter("120"), 120);
  assert.equal(parseRetryAfter(null), null);
  const base = 1_000_000_000_000;
  assert.equal(parseRetryAfter(new Date(base + 5000).toUTCString(), base), 5);
  // Retry-After wins over exponential and is capped at maxMs.
  assert.equal(retryDelayMs({ attempt: 1, retryAfterSeconds: 3 }), 3000);
  assert.equal(retryDelayMs({ attempt: 99, retryAfterSeconds: 9999, maxMs: 30_000 }), 30_000);
  // Exponential without a header: 1s, 2s, 4s…
  assert.equal(retryDelayMs({ attempt: 1 }), 1000);
  assert.equal(retryDelayMs({ attempt: 3 }), 4000);
});

test("respect_robots defaults on, off only when explicitly false", () => {
  assert.equal(resolveRespectRobots(null), true);
  assert.equal(resolveRespectRobots({}), true);
  assert.equal(resolveRespectRobots({ respect_robots: true }), true);
  assert.equal(resolveRespectRobots({ respect_robots: false }), false);
});

console.log("\nlive backlink verifier (§9)");

test("normalizeLinkUrl strips scheme, www and trailing slash", () => {
  assert.equal(normalizeLinkUrl("https://www.Example.com/Page/"), "example.com/page");
  assert.equal(normalizeLinkUrl("example.com/page"), "example.com/page");
  assert.equal(normalizeLinkUrl("http://example.com"), "example.com");
  assert.equal(normalizeLinkUrl("https://example.com/p?id=1"), "example.com/p?id=1");
  assert.equal(normalizeLinkUrl("  "), null);
});

test("sameTarget matches across www/scheme/trailing slash but not different paths", () => {
  assert.equal(sameTarget("https://site.com/a", "http://www.site.com/a/"), true);
  assert.equal(sameTarget("https://site.com/a", "https://site.com/b"), false);
  assert.equal(sameTarget("https://site.com/p?id=1", "https://site.com/p?id=2"), false);
});

test("parseBacklink finds a dofollow link to the target", () => {
  const html = `<p>read <a href="https://mysite.com/landing">best shoes</a> now</p>`;
  const v = parseBacklink(html, { targetUrl: "https://www.mysite.com/landing", anchorText: "best shoes" });
  assert.equal(v.status, "found");
  assert.equal(v.isDofollow, true);
  assert.equal(v.anchorMatches, true);
});

test("parseBacklink flags a nofollow/sponsored link as found-but-not-dofollow", () => {
  const html = `<a href="https://mysite.com/x" rel="nofollow sponsored">anchor</a>`;
  const v = parseBacklink(html, { targetUrl: "https://mysite.com/x" });
  assert.equal(v.status, "found");
  assert.equal(v.isDofollow, false);
});

test("parseBacklink reports missing when the link is not on the page", () => {
  const html = `<a href="https://other.com/y">nope</a>`;
  const v = parseBacklink(html, { targetUrl: "https://mysite.com/x", anchorText: "hi" });
  assert.equal(v.status, "missing");
  assert.equal(v.anchorMatches, false);
});

test("parseBacklink resolves relative hrefs against the page URL", () => {
  const html = `<a href="/landing">anchor</a>`;
  const v = parseBacklink(html, {
    targetUrl: "https://mysite.com/landing",
    pageUrl: "https://mysite.com/blog/post",
  });
  assert.equal(v.status, "found");
});

test("parseBacklink prefers a dofollow match when both exist", () => {
  const html = `
    <a href="https://mysite.com/x" rel="nofollow">first</a>
    <a href="https://mysite.com/x">second</a>`;
  const v = parseBacklink(html, { targetUrl: "https://mysite.com/x" });
  assert.equal(v.status, "found");
  assert.equal(v.isDofollow, true);
  assert.equal(v.anchorFound, "second");
});

console.log("\nwarmup deletion — pool membership (the safety rule)");

const POOL = buildPool([
  "alice@mine.com",
  "Bob@Mine.com", // case-insensitive
  " carol@mine.com ", // trimmed
]);

test("warmup only when BOTH sender and recipient are in the pool", () => {
  assert.equal(
    isWarmupByPool({ fromEmail: "alice@mine.com", recipients: ["bob@mine.com"] }, POOL),
    true,
  );
});

test("case and whitespace do not matter", () => {
  assert.equal(
    isWarmupByPool({ fromEmail: "ALICE@MINE.COM", recipients: [" Bob@Mine.com "] }, POOL),
    true,
  );
});

test("an external recipient makes it NOT warmup", () => {
  assert.equal(
    isWarmupByPool(
      { fromEmail: "alice@mine.com", recipients: ["editor@publisher.com"] },
      POOL,
    ),
    false,
  );
});

test("an external sender makes it NOT warmup (a real reply)", () => {
  assert.equal(
    isWarmupByPool(
      { fromEmail: "editor@publisher.com", recipients: ["alice@mine.com"] },
      POOL,
    ),
    false,
  );
});

test("if ANY of several recipients is external, it is NOT warmup", () => {
  assert.equal(
    isWarmupByPool(
      {
        fromEmail: "alice@mine.com",
        recipients: ["bob@mine.com", "outsider@publisher.com"],
      },
      POOL,
    ),
    false,
  );
});

test("no recipients is never warmup", () => {
  assert.equal(isWarmupByPool({ fromEmail: "alice@mine.com", recipients: [] }, POOL), false);
});

test("empty pool means nothing is ever warmup", () => {
  assert.equal(
    isWarmupByPool({ fromEmail: "alice@mine.com", recipients: ["bob@mine.com"] }, buildPool([])),
    false,
  );
});

test("recipientsOf pulls to_email plus cc/bcc from meta", () => {
  const row = {
    from_email: "alice@mine.com",
    to_email: "bob@mine.com",
    meta: { cc: "carol@mine.com", bcc: ["dave@mine.com"] },
  };
  const recips = recipientsOf(row);
  assert.deepEqual(recips.sort(), ["bob@mine.com", "carol@mine.com", "dave@mine.com"].sort());
});

test("a cc to an external address blocks the whole message", () => {
  const row = {
    from_email: "alice@mine.com",
    to_email: "bob@mine.com",
    meta: { cc: "spy@publisher.com" },
  };
  assert.equal(messageIsWarmup(row, POOL), false);
});

console.log("\nwarmup deletion — retention");

test("parseRetention normalises and defaults to 7d", () => {
  assert.equal(parseRetention("today"), "today");
  assert.equal(parseRetention("7 days"), "7d");
  assert.equal(parseRetention("2 weeks"), "14d");
  assert.equal(parseRetention("nonsense"), "7d");
  assert.equal(parseRetention(undefined), "7d");
});

test("resolveRetention prefers the per-mailbox override", () => {
  assert.equal(resolveRetention("14d", "today"), "14d");
  assert.equal(resolveRetention(null, "today"), "today");
  assert.equal(resolveRetention(undefined, undefined), "7d");
});

test("'today' cutoff is the start of the current UTC day", () => {
  const now = new Date("2026-08-30T15:00:00Z");
  assert.equal(retentionCutoff("today", now).toISOString(), "2026-08-30T00:00:00.000Z");
  // Sent earlier today: NOT expired yet.
  assert.equal(isPastRetention("2026-08-30T09:00:00Z", "today", now), false);
  // Sent yesterday: expired.
  assert.equal(isPastRetention("2026-08-29T23:59:00Z", "today", now), true);
});

test("7d / 14d cutoffs measure back from now", () => {
  const now = new Date("2026-08-30T12:00:00Z");
  assert.equal(isPastRetention("2026-08-22T12:00:00Z", "7d", now), true);
  assert.equal(isPastRetention("2026-08-25T12:00:00Z", "7d", now), false);
  assert.equal(isPastRetention("2026-08-15T00:00:00Z", "14d", now), true);
});

test("a missing or unparseable timestamp never expires", () => {
  assert.equal(isPastRetention(null, "today"), false);
  assert.equal(isPastRetention("not-a-date", "7d"), false);
});

console.log("\nwarmup deletion — the delete decision");

test("deletes only warmup that is past retention", () => {
  const now = new Date("2026-08-30T12:00:00Z");
  const warmupOld = {
    from_email: "alice@mine.com",
    to_email: "bob@mine.com",
    sent_at: "2026-08-01T12:00:00Z",
  };
  assert.equal(shouldDeleteMessage(warmupOld, POOL, "7d", now).delete, true);
});

test("never deletes an outreach email, however old", () => {
  const now = new Date("2026-08-30T12:00:00Z");
  const outreach = {
    from_email: "alice@mine.com",
    to_email: "editor@publisher.com",
    sent_at: "2020-01-01T12:00:00Z",
  };
  const decision = shouldDeleteMessage(outreach, POOL, "today", now);
  assert.equal(decision.delete, false);
  assert.equal(decision.reason, "external_counterparty");
});

test("holds warmup that is still within retention", () => {
  const now = new Date("2026-08-30T12:00:00Z");
  const recent = {
    from_email: "alice@mine.com",
    to_email: "bob@mine.com",
    sent_at: "2026-08-29T12:00:00Z",
  };
  const decision = shouldDeleteMessage(recent, POOL, "7d", now);
  assert.equal(decision.delete, false);
  assert.equal(decision.reason, "within_retention");
});

console.log("\nwarmup deletion — batch + grace + settings");

test("batchIsSane guards the abort threshold", () => {
  assert.equal(batchIsSane(0), true);
  assert.equal(batchIsSane(MAX_DELETE_BATCH), true);
  assert.equal(batchIsSane(MAX_DELETE_BATCH + 1), false);
  assert.equal(batchIsSane(-1), false);
});

test("hard-delete grace measures from deleted_at", () => {
  const now = new Date("2026-08-30T12:00:00Z");
  assert.equal(isPastGrace("2026-08-20T12:00:00Z", 7, now), true);
  assert.equal(isPastGrace("2026-08-28T12:00:00Z", 7, now), false);
  assert.equal(isPastGrace(null, 7, now), false);
});

test("deletion is disabled unless the workspace opts in", () => {
  assert.equal(readDeletionSettings(null).autoDeleteEnabled, false);
  assert.equal(readDeletionSettings({}).autoDeleteEnabled, false);
  const on = readDeletionSettings({ warmup: { auto_delete_enabled: true, delete_after: "14d" } });
  assert.equal(on.autoDeleteEnabled, true);
  assert.equal(on.deleteAfter, "14d");
});

console.log("\ndiscovery — footprint expansion");

test("interpolate replaces every keyword token", () => {
  assert.equal(interpolate(`${KEYWORD_TOKEN} "write for us"`, "tech"), 'tech "write for us"');
  assert.equal(interpolate("no token here", "tech"), "no token here");
});

test("expandNiche folds in synonyms and dedupes", () => {
  const expanded = expandNiche("tech");
  assert.ok(expanded.includes("tech"));
  assert.ok(expanded.includes("technology"));
  assert.ok(expanded.includes("software"));
  // First element is the niche itself.
  assert.equal(expanded[0], "tech");
  // No duplicates.
  assert.equal(new Set(expanded.map((s) => s.toLowerCase())).size, expanded.length);
});

test("expandNiche without synonyms returns just the niche", () => {
  assert.deepEqual(expandNiche("tech", false), ["tech"]);
  assert.deepEqual(expandNiche("  ", true), []);
});

test("expandFootprints('tech') returns interpolated, deduped queries", () => {
  const queries = expandFootprints("tech");
  assert.ok(queries.length > 0);
  // Every query is interpolated — no leftover placeholder.
  assert.ok(queries.every((q) => !q.includes(KEYWORD_TOKEN)));
  // Covers the niche and at least one synonym across the templates.
  assert.ok(queries.some((q) => q.startsWith("tech ")));
  assert.ok(queries.some((q) => q.startsWith("technology ")));
  assert.ok(queries.some((q) => q.includes('"write for us"')));
  // Deduped.
  assert.equal(new Set(queries.map((q) => q.toLowerCase())).size, queries.length);
  // Count matches templates × keywords (minus dedupe).
  assert.ok(queries.length <= FOOTPRINT_TEMPLATES.length * expandNiche("tech").length);
});

test("expandFootprints honours a custom template list and synonym toggle", () => {
  const queries = expandFootprints("tech", {
    templates: [`${KEYWORD_TOKEN} inurl:write-for-us`],
    includeSynonyms: false,
  });
  assert.deepEqual(queries, ["tech inurl:write-for-us"]);
});

test("expandFootprints ignores templates missing the token", () => {
  const queries = expandFootprints("tech", {
    templates: ["bad template", `${KEYWORD_TOKEN} "write for us"`],
    includeSynonyms: false,
  });
  assert.deepEqual(queries, ['tech "write for us"']);
});

console.log("\ndiscovery — geo params");

test("WORLDWIDE omits gl so results are unbiased", () => {
  const params = getGeoParams(WORLDWIDE);
  assert.equal(params.gl, undefined);
  assert.deepEqual(params, {});
});

test("null / empty / unknown geo degrades to worldwide", () => {
  assert.deepEqual(getGeoParams(null), {});
  assert.deepEqual(getGeoParams(""), {});
  assert.deepEqual(getGeoParams("ZZ"), {});
});

test("a country code yields gl, hl and google_domain", () => {
  const gb = getGeoParams("GB");
  assert.equal(gb.gl, "gb");
  assert.equal(gb.hl, "en");
  assert.equal(gb.google_domain, "google.co.uk");
  // Case-insensitive input.
  assert.deepEqual(getGeoParams("gb"), gb);
});

test("a valid country without an override defaults to en / google.com", () => {
  const fj = getGeoParams("FJ");
  assert.equal(fj.gl, "fj");
  assert.equal(fj.hl, "en");
  assert.equal(fj.google_domain, "google.com");
});

test("isCountryCode + geoOptions expose the picker list", () => {
  assert.equal(isCountryCode("US"), true);
  assert.equal(isCountryCode("zz"), false);
  const options = geoOptions();
  assert.equal(options[0]?.code, WORLDWIDE);
  assert.ok(options.length > 200);
});

console.log("\ndiscovery — platform noise filter");

test("known platforms and their subdomains are noise", () => {
  assert.equal(isNoiseDomain("medium.com"), true);
  assert.equal(isNoiseDomain("foo.medium.com"), true);
  assert.equal(isNoiseDomain("news.google.com"), true);
  assert.equal(isNoiseDomain("linkedin.com"), true);
  assert.equal(isNoiseDomain("www.reddit.com"), true);
  assert.equal(isNoiseUrl("https://www.youtube.com/watch?v=x"), true);
});

test("a real publisher domain is not noise", () => {
  assert.equal(isNoiseDomain("techcrunch-lookalike-blog.com"), false);
  assert.equal(isNoiseUrl("https://someblog.io/write-for-us"), false);
  // Empty / malformed is treated as noise (dropped).
  assert.equal(isNoiseDomain(""), true);
});

console.log("\ndiscovery — opportunity score");

test("more positive signals raise the score, clamped to 0–100", () => {
  const bare = scoreOpportunity({ bestPosition: 20 });
  const strong = scoreOpportunity({
    hasWriteForUsPage: true,
    bestPosition: 1,
    postCadenceDays: 2,
    hasContactInfo: true,
    authorBioDofollow: true,
  });
  assert.ok(strong > bare);
  assert.ok(strong <= 100 && strong >= 0);
  assert.ok(bare >= 0);
  // A write-for-us page alone is worth its weight.
  assert.equal(scoreOpportunity({ hasWriteForUsPage: true }), 30);
});

test("SERP position 1 scores higher than a low rank", () => {
  assert.ok(scoreOpportunity({ bestPosition: 1 }) > scoreOpportunity({ bestPosition: 10 }));
});

test("a link-farm penalty lowers the score", () => {
  const clean = scoreOpportunity({ hasWriteForUsPage: true, authorBioDofollow: true });
  const farm = scoreOpportunity({
    hasWriteForUsPage: true,
    authorBioDofollow: true,
    outboundLinksPerPost: 200,
  });
  assert.ok(farm < clean);
});

test("unknown signals contribute nothing (score climbs as data arrives)", () => {
  assert.equal(scoreOpportunity({}), 0);
  assert.equal(scoreOpportunity({ postCadenceDays: null, bestPosition: null }), 0);
});

console.log("\ndiscovery — suppression + dedupe predicates");

test("domain suppression matches exact and subdomains", () => {
  const sets: SuppressionSets = emptySuppression();
  sets.domains.add("competitor.com");
  assert.equal(isDomainSuppressed("competitor.com", sets), true);
  assert.equal(isDomainSuppressed("www.competitor.com", sets), true);
  assert.equal(isDomainSuppressed("blog.competitor.com", sets), true);
  assert.equal(isDomainSuppressed("notcompetitor.com", sets), false);
});

test("email suppression matches address and suppressed domain", () => {
  const sets: SuppressionSets = emptySuppression();
  sets.emails.add("editor@site.com");
  sets.domains.add("owned.com");
  assert.equal(isEmailSuppressed("editor@site.com", sets), true);
  assert.equal(isEmailSuppressed("EDITOR@SITE.COM", sets), true);
  assert.equal(isEmailSuppressed("anyone@owned.com", sets), true);
  assert.equal(isEmailSuppressed("hello@elsewhere.com", sets), false);
});

console.log("\ndiscovery — sitemap + rss parsing");

test("parseSitemap reads a urlset and a sitemapindex", () => {
  const urlset = parseSitemap(
    `<?xml version="1.0"?><urlset><url><loc>https://a.com/p1</loc><lastmod>2026-08-30</lastmod></url><url><loc>https://a.com/p2</loc></url></urlset>`,
  );
  assert.equal(urlset.urls.length, 2);
  assert.equal(urlset.urls[0]?.loc, "https://a.com/p1");
  assert.equal(urlset.urls[0]?.lastmod, "2026-08-30");

  const index = parseSitemap(
    `<sitemapindex><sitemap><loc>https://a.com/post-sitemap.xml</loc></sitemap></sitemapindex>`,
  );
  assert.deepEqual(index.sitemaps, ["https://a.com/post-sitemap.xml"]);
  // Malformed never throws.
  assert.deepEqual(parseSitemap("<<<not xml").urls, []);
});

test("recentFromSitemap keeps only in-window, newest first", () => {
  const now = new Date("2026-09-02T00:00:00Z");
  const recent = recentFromSitemap(
    [
      { loc: "old", lastmod: "2026-06-01" },
      { loc: "new", lastmod: "2026-09-01" },
      { loc: "mid", lastmod: "2026-08-20" },
      { loc: "nodate", lastmod: null },
    ],
    30,
    now,
  );
  assert.deepEqual(recent.map((r) => r.loc), ["new", "mid"]);
});

test("parseFeed reads RSS and Atom", () => {
  const rss = parseFeed(
    `<rss><channel><item><title>Post A</title><link>https://a.com/a</link><pubDate>Mon, 01 Sep 2026 10:00:00 GMT</pubDate></item></channel></rss>`,
  );
  assert.equal(rss.length, 1);
  assert.equal(rss[0]?.url, "https://a.com/a");
  assert.equal(rss[0]?.title, "Post A");

  const atom = parseFeed(
    `<feed><entry><title>Post B</title><link href="https://a.com/b" rel="alternate"/><updated>2026-09-01T10:00:00Z</updated></entry></feed>`,
  );
  assert.equal(atom[0]?.url, "https://a.com/b");
});

test("recentFromFeed filters by window", () => {
  const now = new Date("2026-09-02T00:00:00Z");
  const items = recentFromFeed(
    [
      { url: "new", publishedAt: "2026-09-01T00:00:00Z", title: null },
      { url: "old", publishedAt: "2026-01-01T00:00:00Z", title: null },
    ],
    30,
    now,
  );
  assert.deepEqual(items.map((i) => i.url), ["new"]);
});

console.log("\ndiscovery — guest detection + bio link");

test("a guest post with a bio + external link scores high", () => {
  const html = `<html><body>
    <article><h1>Great SEO Tips</h1>
    <p>This is a guest post by Jane Smith.</p>
    <div class="author-bio">Jane runs
      <a href="https://janes-agency.com">Jane's Agency</a>.
    </div></article></body></html>`;
  const d = detectGuestPost(html, "https://publisher.com/great-seo-tips");
  assert.ok(d.score >= 45);
  assert.equal(d.authorName, "Jane Smith");
  assert.ok(d.bioLinks.includes("https://janes-agency.com/"));
});

test("an ordinary post without guest signals scores low", () => {
  const html = `<html><body><article><h1>Our news</h1><p>Company update.</p></article></body></html>`;
  const d = detectGuestPost(html, "https://publisher.com/news");
  assert.ok(d.score < 45);
});

test("bio link resolves to a destination domain, not the source", () => {
  assert.equal(
    pickDestinationLink(["https://janes-agency.com/about"], "publisher.com"),
    "https://janes-agency.com/about",
  );
  // Skips the publisher's own domain.
  assert.equal(pickDestinationLink(["https://publisher.com/x"], "publisher.com"), null);
  assert.equal(destinationFromResolved("https://janes-agency.com/about", "publisher.com"), "janes-agency.com");
  assert.equal(destinationFromResolved("https://www.publisher.com/y", "publisher.com"), null);
});

console.log("\ndiscovery — freshness score");

test("freshness is recency-weighted within the window", () => {
  const now = new Date("2026-09-02T00:00:00Z");
  const twoDays = freshnessScore("2026-08-31T00:00:00Z", 30, now);
  const twentyFive = freshnessScore("2026-08-08T00:00:00Z", 30, now);
  assert.ok(twoDays > twentyFive);
  assert.equal(freshnessScore(null, 30, now), 0);
  assert.equal(freshnessScore("2026-01-01T00:00:00Z", 30, now), 0); // out of window
});

test("inferTopic strips a trailing site-name suffix", () => {
  assert.equal(inferTopic("Great SEO Tips | Publisher Blog"), "Great SEO Tips");
  assert.equal(inferTopic("Great SEO Tips - Publisher"), "Great SEO Tips");
  assert.equal(inferTopic(null), null);
});

console.log("\ndiscovery — contact enrichment");

test("pickBestEmail prefers an on-domain named person", () => {
  const pick = pickBestEmail(
    ["info@dest.com", "jane@dest.com", "hello@other.com"],
    "dest.com",
  );
  assert.equal(pick?.email, "jane@dest.com");
  assert.equal(pick?.onDomain, true);
});

test("pickBestEmail falls back to off-domain when nothing on-domain", () => {
  const pick = pickBestEmail(["hello@other.com"], "dest.com");
  assert.equal(pick?.email, "hello@other.com");
  assert.equal(pick?.onDomain, false);
});

test("pickBestEmail prefers a role inbox over noreply, on-domain", () => {
  const pick = pickBestEmail(["noreply@dest.com", "editor@dest.com"], "dest.com");
  assert.equal(pick?.email, "editor@dest.com");
});

test("pickBestEmail returns null for no candidates", () => {
  assert.equal(pickBestEmail([], "dest.com"), null);
});

test("normalizePhone yields E.164 + region, rejects junk", () => {
  const us = normalizePhone("+1 415 555 2671");
  assert.equal(us?.e164, "+14155552671");
  assert.equal(us?.region, "US");
  // National format with a region hint.
  const gb = normalizePhone("020 7946 0958", "GB");
  assert.equal(gb?.region, "GB");
  assert.ok(gb?.e164.startsWith("+44"));
  // Not a phone number.
  assert.equal(normalizePhone("12"), null);
  assert.equal(normalizePhone(""), null);
});

console.log("\ndiscovery — campaign compliance");

test("only verified, non-suppressed, non-role authors are eligible", () => {
  const base = { email: "jane@dest.com" as string | null, emailStatus: "verified" as const, suppressed: false };
  assert.equal(authorEligibility(base).eligible, true);
  assert.equal(authorEligibility({ ...base, emailStatus: "unverified" }).eligible, false);
  assert.equal(authorEligibility({ ...base, suppressed: true }).eligible, false);
  assert.equal(authorEligibility({ ...base, email: null }).eligible, false);
  // Role address blocked unless opted in.
  const role = { email: "info@dest.com", emailStatus: "verified" as const, suppressed: false };
  assert.equal(authorEligibility(role).eligible, false);
  assert.equal(authorEligibility(role, { allowRole: true }).eligible, true);
});

test("phone region flags are advisory and region-specific", () => {
  assert.ok(phoneComplianceFlags("GB").some((f) => f.includes("TPS")));
  assert.ok(phoneComplianceFlags("US").some((f) => f.includes("DNC")));
  assert.ok(phoneComplianceFlags("DE").some((f) => f.includes("PECR")));
  assert.deepEqual(phoneComplianceFlags(null), []);
  assert.deepEqual(phoneComplianceFlags("ZZ"), []);
});

console.log("\ndiscovery — csv export");

test("toCsv quotes fields with commas, quotes and newlines", () => {
  const csv = toCsv(
    ["Domain", "Note"],
    [
      ["a.com", "plain"],
      ["b.com", 'has "quote", and comma'],
      ["c.com", null],
    ],
  );
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "Domain,Note");
  assert.equal(lines[1], "a.com,plain");
  assert.equal(lines[2], 'b.com,"has ""quote"", and comma"');
  assert.equal(lines[3], "c.com,");
});

console.log("\navailability — domain dedup checker");

test("parseDomainList normalizes urls, strips www, dedupes", () => {
  const list = parseDomainList(
    "example.com, https://www.Example.com/blog\nhttp://Second.co.uk\n  third.org  \nnotadomain",
  );
  assert.deepEqual(list, ["example.com", "second.co.uk", "third.org"]);
});

test("parseDomainList drops blanks and bare tokens without a dot", () => {
  assert.deepEqual(parseDomainList(""), []);
  assert.deepEqual(parseDomainList("localhost\nhello world"), []);
});

test("buildVerdicts marks unmatched domains available, preserves order", () => {
  const hits = new Map<string, AvailabilityHit[]>([
    ["taken.com", [{ source: "website", detail: "prospecting · pending" }]],
  ]);
  const out = buildVerdicts(["fresh.com", "taken.com"], hits);
  assert.equal(out[0]!.domain, "fresh.com");
  assert.equal(out[0]!.available, true);
  assert.equal(out[1]!.available, false);
});

test("buildVerdicts orders hits strongest-signal first", () => {
  const hits = new Map<string, AvailabilityHit[]>([
    [
      "x.com",
      [
        { source: "website", detail: "prospecting · pending" },
        { source: "deal", detail: "deal · won" },
      ],
    ],
  ]);
  const [verdict] = buildVerdicts(["x.com"], hits);
  assert.equal(verdict!.hits[0]!.source, "deal");
  assert.equal(verdict!.hits[1]!.source, "website");
});

console.log("\nlead sourcing — query generation");

test("expandLeadQueries interpolates industry × location, deduped", () => {
  const qs = expandLeadQueries("dentists", "Texas");
  assert.ok(qs.includes("dentists in Texas"));
  assert.ok(qs.includes("dentists Texas contact"));
  // Order-stable and unique.
  assert.equal(qs.length, new Set(qs).size);
});

test("expandLeadQueries uses location-free templates when no location", () => {
  const qs = expandLeadQueries("plumbers", "");
  assert.ok(qs.includes("plumbers"));
  assert.ok(qs.every((q) => !q.includes("  ") && q.trim() === q));
});

test("expandLeadQueries folds in extra industries", () => {
  const qs = expandLeadQueries("dentist", "Ohio", { extraIndustries: ["dental clinic"] });
  assert.ok(qs.some((q) => q.includes("dental clinic")));
  assert.ok(qs.some((q) => q.includes("dentist")));
});

test("expandLeadQueries returns nothing for an empty industry", () => {
  assert.deepEqual(expandLeadQueries("", "Texas"), []);
});

void (async () => {
  await runPurgeScenarios(atest);

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
})();
