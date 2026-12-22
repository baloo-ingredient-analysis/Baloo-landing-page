// Error monitoring — browser (Order S6). Next.js auto-loads this file on the client.
//
// Uses the PUBLIC DSN because it necessarily ships to the browser. A Sentry DSN is NOT a secret (it's
// a write-only ingest key; abuse is handled Sentry-side by rate limits + an allowed-domains list), so
// a NEXT_PUBLIC_ prefix is correct here — unlike our real secrets.
//
// The SDK is loaded on demand and only when a DSN is set: imported normally, it added its full weight
// to every page even though monitoring is off.

type SentryModule = typeof import("@sentry/nextjs");
let sentry: SentryModule | null = null;

if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  void import("@sentry/nextjs").then((Sentry) => {
    Sentry.init({
      dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
      tracesSampleRate: Number(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
      // Session Replay stays OFF by default (privacy + cost); turn on deliberately later if wanted.
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      sendDefaultPii: false,
    });
    sentry = Sentry;
  });
}

// Instruments client-side navigations so a broken route transition is captured.
export const onRouterTransitionStart: SentryModule["captureRouterTransitionStart"] = (...args) =>
  sentry?.captureRouterTransitionStart(...args);
