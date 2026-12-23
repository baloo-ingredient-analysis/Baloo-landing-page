import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";
import { safeRedirectUrl } from "@/lib/safeRedirect";

// OAuth / magic-link / recovery landing (Order G2): exchanges the PKCE code for a session cookie,
// then sends the user on (the client's useAuth picks the session up and routes to /welcome if the
// handle-setup step is still pending).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");

  if (code) {
    const sb = await supabaseServer();
    if (sb) await sb.auth.exchangeCodeForSession(code);
  }

  // `next` lets a flow land somewhere other than home once the session exists — the password-reset
  // link (S7c) uses it to reach /auth/reset in a recovery session. Same-origin only
  // (lib/safeRedirect), so it can never become an open redirect.
  return NextResponse.redirect(safeRedirectUrl(url.searchParams.get("next"), url.origin));
}
