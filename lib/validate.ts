// Tiny guards for ids and free text arriving from a request.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Postgres throws on a malformed uuid, which would surface as a 500. Check first and answer 400/404.
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

// Trimmed and capped text, or null when there is nothing usable.
export function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  return v.trim().slice(0, max).trim() || null;
}

// Longest text we store per field. UI copy stays far below these; they exist so a script can't park
// megabytes in a row that every page render then has to read.
export const MAX_TEXT = {
  listDescription: 1000,
  itemNote: 500,
  displayName: 60,
  productName: 200,
  brand: 120,
  barcode: 32,
  searchQuery: 100,
} as const;
