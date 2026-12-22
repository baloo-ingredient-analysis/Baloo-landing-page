"use client";

// Browser Supabase client (Order G2). Lazy and null when env is absent — the app must run with
// no Supabase configured (same optional-infra rule as the DB and the cache). The anon /
// publishable key is public BY DESIGN; the Vercel↔Supabase integration provides both key styles, so we
// accept either.
//
// This client is for AUTH ONLY. The public roles have no privileges on our tables (drizzle/0020), so
// `.from("…")` will not work here: data goes through our API routes, which enforce the rules.
//
// The SDK is imported on demand, so it isn't part of the JavaScript every page must load before it
// becomes interactive.

import type { SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const authConfigured = Boolean(url && key);

let client: Promise<SupabaseClient | null> | null = null;

export function supabaseBrowser(): Promise<SupabaseClient | null> {
  if (!url || !key) return Promise.resolve(null);
  client ??= import("@supabase/ssr")
    .then(({ createBrowserClient }) => createBrowserClient(url, key) as SupabaseClient)
    .catch((err) => {
      console.error("supabase client failed to load:", err);
      client = null; // let the next call retry (a dropped connection, usually)
      return null;
    });
  return client;
}
