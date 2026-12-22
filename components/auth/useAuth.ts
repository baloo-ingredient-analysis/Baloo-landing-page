"use client";

// Client auth state (Order G2): /api/me is the source of truth, re-read when the Supabase session
// changes. `available: false` means Supabase env isn't configured — auth UI renders nothing
// and the site behaves exactly as pre-G2.
//
// ONE store for the whole page. The header alone mounts this hook three times, and every mount used to
// fetch /api/me twice (on mount, and again on Supabase's INITIAL_SESSION event), each call costing a
// round-trip to Supabase Auth and a query. Now all of them share a single read.

import { useEffect, useSyncExternalStore } from "react";
import { authConfigured, supabaseBrowser } from "@/lib/supabase/client";
import type { Profile } from "@/lib/db/schema";

export type AuthUser = { id: string; email: string | null; isAnonymous: boolean };

export type AuthState = {
  loading: boolean;
  available: boolean;
  user: AuthUser | null;
  profile: Profile | null;
};

const INITIAL: AuthState = { loading: true, available: false, user: null, profile: null };

let state = INITIAL;
const listeners = new Set<() => void>();

function set(next: AuthState) {
  state = next;
  listeners.forEach((l) => l());
}

async function load(): Promise<void> {
  if (!authConfigured) {
    set({ loading: false, available: false, user: null, profile: null });
    return;
  }
  try {
    const res = await fetch("/api/me");
    const data = await res.json();
    set({ loading: false, available: true, user: data.user, profile: data.profile });
  } catch {
    set({ ...state, loading: false, available: true });
  }
}

// Calls that arrive while a read is in flight share ONE follow-up read: the session may have changed
// after the current request left, so returning its answer could be stale.
let inflight: Promise<void> | null = null;
let queued: Promise<void> | null = null;

export function refresh(): Promise<void> {
  if (!inflight) {
    inflight = load().finally(() => {
      inflight = null;
    });
    return inflight;
  }
  queued ??= inflight.then(() => {
    queued = null;
    return refresh();
  });
  return queued;
}

let started = false;
function start() {
  if (started) return;
  started = true;
  void refresh();
  void supabaseBrowser().then((sb) => {
    sb?.auth.onAuthStateChange((event) => {
      // Neither of these changes who the user is: the first repeats what we just read, the second is
      // Supabase renewing the same session in the background.
      if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") return;
      // Deferred: Supabase holds its auth lock while this callback runs.
      setTimeout(() => void refresh(), 0);
    });
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAuth() {
  const current = useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
  useEffect(start, []);
  return { ...current, refresh };
}
