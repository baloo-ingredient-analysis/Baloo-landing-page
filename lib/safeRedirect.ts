// Turn a `next` query param into a destination on OUR origin, or home. Resolving the URL and comparing
// origins is the only reliable test: a pattern like "starts with / but not //" still lets "/\evil.com"
// through, which browsers read as "//evil.com".
export function safeRedirectUrl(next: string | null | undefined, origin: string): URL {
  const home = new URL("/", origin);
  if (!next || !next.startsWith("/")) return home;
  try {
    const dest = new URL(next, origin);
    return dest.origin === home.origin ? dest : home;
  } catch {
    return home;
  }
}
