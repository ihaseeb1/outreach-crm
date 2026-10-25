import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Everything except static assets, image files, and the public API
    // routes that authorise themselves (cron secret, tracking HMAC,
    // unsubscribe token, OAuth state, signup flags) and therefore never
    // need a session check. Those routes previously paid a full Supabase
    // Auth round-trip in middleware on every hit — including every
    // tracking-pixel fetch — for no benefit. Skipping middleware for
    // them is what keeps Fluid CPU down without touching any auth logic:
    // each route still enforces its own authorisation.
    "/((?!_next/static|_next/image|favicon.ico|api/cron(?:/|$)|api/track(?:/|$)|api/unsubscribe(?:/|$)|api/oauth(?:/|$)|api/auth(?:/|$)|api/public(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
