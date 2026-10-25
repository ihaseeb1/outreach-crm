import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";

type CookieToSet = { name: string; value: string; options?: CookieOptions };

const PUBLIC_PREFIXES = [
  "/login",
  "/signup",
  "/auth",
  "/unsubscribe",
  "/api/cron",
  "/api/auth",
  "/api/unsubscribe",
  "/api/public",
  // Open and click tracking. Fetched by the recipient's mail client, which has
  // no session — without this the pixel would redirect to /login and no open
  // could ever be recorded. Each request authorises itself with the HMAC it
  // carries; see mail/tracking.ts.
  "/api/track",
  // The OAuth callback arrives via a third-party redirect; it authenticates
  // itself with the encrypted state parameter rather than a session.
  "/api/oauth",
];

export async function updateSession(request: NextRequest) {
  // Public paths need no session at all, so decide that FIRST — before
  // creating a Supabase client and calling getUser(). Previously every
  // public hit (login page, tracking pixel, cron tick, unsubscribe link)
  // paid a Supabase Auth round-trip in middleware for a result that was
  // then ignored. Returning early keeps that cost at zero for public
  // traffic. Protected paths are untouched: they still go through the
  // full getUser() check and login redirect below. The only behaviour
  // change is that a session token is no longer refreshed while sitting
  // on a public page; it still refreshes on every protected page.
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
  if (isPublic) {
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });

  // Second option in each pair is what the Supabase↔Vercel integration sets.
  const supabase = createServerClient(
    (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL)!,
    (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  // Refreshes the auth token; must run before any auth check.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Public paths already returned above, so reaching here means the
  // path is protected and an unauthenticated visitor must go to /login.
  if (!user) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }

  return response;
}
