import type { SupabaseClient } from "@supabase/supabase-js";

import {
  decryptSecretWithKey,
  encryptSecretWithKey,
  parseEncryptionKey,
} from "@/lib/crypto";
import { env } from "@/lib/env";

/**
 * One-off APP_ENCRYPTION_KEY rotation, run by the fast-lane tick.
 *
 * Why this exists: the dashboard host (Netlify) never received
 * APP_ENCRYPTION_KEY, and the value is unrecoverable from GitHub Secrets
 * (write-only) and Vercel (Sensitive). The only holder of the old key is
 * the GitHub Actions runner, so rotation has to happen there: this step
 * re-encrypts every mailbox's stored credentials from the runner's
 * current key to a new key staged in the service-role-only
 * `key_rotation` table, then deletes the staging row. The operator then
 * points the GitHub secret and the dashboard env at the new key.
 *
 * Safety shape:
 * - Dormant unless a staging row exists; the common tick pays one
 *   indexed select.
 * - Every row is decrypted, re-encrypted and round-trip-verified in
 *   memory before any write, so a bad staging key changes nothing.
 * - A row that already decrypts under the new key (a previous run died
 *   mid-write) is kept as-is, making the step idempotent and safe to
 *   retry on the next tick.
 * - On success the staging row is deleted and this process switches to
 *   the new key, so the rest of the tick sends normally.
 */
export async function runKeyRotationIfStaged(
  supabase: SupabaseClient,
): Promise<void> {
  const { data: staged, error: stagedError } = await supabase
    .from("key_rotation")
    .select("new_key")
    .eq("id", 1)
    .maybeSingle();

  if (stagedError) {
    // Table missing (rotation never staged) is the expected steady
    // state until the migration lands; anything else is worth a log line
    // but must not stop the tick.
    if (!/key_rotation/.test(stagedError.message)) {
      console.error(`key rotation: staging check failed: ${stagedError.message}`);
    }
    return;
  }
  if (!staged) return;

  const newKeyRaw = (staged as { new_key: string }).new_key;
  let newKey: Buffer;
  try {
    newKey = parseEncryptionKey(newKeyRaw);
  } catch (error) {
    console.error(
      `key rotation: staged key is invalid, nothing changed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return;
  }
  const oldKey = parseEncryptionKey(env.encryptionKey());

  const { data: rows, error: rowsError } = await supabase
    .from("mailboxes")
    .select("id, email, encrypted_credentials")
    .not("encrypted_credentials", "is", null);

  if (rowsError) {
    console.error(`key rotation: mailbox read failed: ${rowsError.message}`);
    return;
  }

  type Row = { id: string; email: string; encrypted_credentials: string };
  const mailboxes = (rows ?? []) as Row[];

  // Phase 1: decrypt + re-encrypt + verify everything in memory.
  const prepared: { id: string; email: string; next: string; already: boolean }[] = [];
  for (const row of mailboxes) {
    let plaintext: string;
    let already = false;
    try {
      plaintext = decryptSecretWithKey(row.encrypted_credentials, oldKey);
    } catch {
      try {
        plaintext = decryptSecretWithKey(row.encrypted_credentials, newKey);
        already = true;
      } catch {
        console.error(
          `key rotation: ${row.email} decrypts under neither key — aborting, nothing changed.`,
        );
        return;
      }
    }
    const next = already
      ? row.encrypted_credentials
      : encryptSecretWithKey(plaintext, newKey);
    // Round-trip: the value we are about to store must decrypt under the
    // new key to the exact plaintext we started from.
    if (decryptSecretWithKey(next, newKey) !== plaintext) {
      console.error(
        `key rotation: round-trip check failed for ${row.email} — aborting, nothing changed.`,
      );
      return;
    }
    prepared.push({ id: row.id, email: row.email, next, already });
  }

  // Phase 2: write. A failure here leaves the staging row in place; the
  // next tick retries and skips rows already on the new key.
  let rotated = 0;
  for (const item of prepared) {
    if (item.already) continue;
    const { error } = await supabase
      .from("mailboxes")
      .update({ encrypted_credentials: item.next })
      .eq("id", item.id);
    if (error) {
      console.error(
        `key rotation: write failed for ${item.email}: ${error.message} — will retry next tick.`,
      );
      return;
    }
    rotated += 1;
  }

  const { error: deleteError } = await supabase
    .from("key_rotation")
    .delete()
    .eq("id", 1);
  if (deleteError) {
    console.error(
      `key rotation: all rows rotated but staging cleanup failed: ${deleteError.message}`,
    );
    return;
  }

  // This process now holds the new key; the rest of the tick must use it.
  process.env.APP_ENCRYPTION_KEY = newKeyRaw;
  console.log(
    `key rotation: complete — ${rotated} mailbox(es) re-encrypted, ${prepared.length - rotated} already on the new key.`,
  );
}
