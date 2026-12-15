"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Polls the server component back into life while a job is in flight — the
 * zero-cost stand-in for a websocket. Mounted only while `active`, it calls
 * router.refresh() on an interval so the run's progress counters and new
 * results stream in without the operator reloading.
 */
export function LiveRefresh({
  active,
  intervalMs = 20000,
}: {
  active: boolean;
  intervalMs?: number;
}) {
  const router = useRouter();

  useEffect(() => {
    if (!active) return;
    // Egress guard (2026-12-16): every refresh re-runs the whole server
    // page (hundreds of KB of Supabase reads). At 4s an open run page burned
    // ~0.5 GB/hour. 20s still feels live, hidden tabs skip refreshes, and
    // polling stops after ~30 minutes — a manual reload resumes it.
    let refreshes = 0;
    const id = setInterval(() => {
      if (document.hidden) return;
      refreshes += 1;
      if (refreshes > 90) {
        clearInterval(id);
        return;
      }
      router.refresh();
    }, intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs, router]);

  return null;
}
