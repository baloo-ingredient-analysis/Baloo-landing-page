// Tidy a raw product name for DISPLAY (share cards, lists). Catalog names mostly come from Open Food
// Facts and are usually clean, but some carry a brand and/or a pack size baked into the name string
// (e.g. "Nutella – Ferrero – 400.0 g"), and long names need to truncate on a word boundary rather than
// mid-word. Pure + unit-tested; display-only, never mutates stored data.

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A trailing pack-size token: "– 400.0 g", " 1,5 L", "330ml", " 6 x 25 g" (the leading separator and
// the number+unit; the unit list is the common food ones).
const SIZE_TAIL = /\s*[–—-]?\s*\d+(?:[.,]\d+)?\s*(?:g|kg|mg|ml|cl|l|oz|lb)\b\.?$/i;

/** Strip a baked-in brand/size tail and tidy a product name for display. Returns the original (trimmed)
 *  when there is nothing to strip. */
export function cleanProductName(name: string, brand?: string | null): string {
  const original = (name ?? "").trim();
  if (!original) return "";
  let s = original.replace(SIZE_TAIL, "").trim();
  // Drop a trailing " – Brand" when we actually know the brand.
  const b = brand?.trim();
  if (b) s = s.replace(new RegExp(`\\s*[–—-]\\s*${escapeRegExp(b)}\\s*$`, "i"), "").trim();
  // Collapse a remaining spaced-dash "Name – Brand [– size]" tail to the product name. Only a SPACED
  // en/em dash counts as the separator, so hyphenated names ("Coca-Cola", "7-Up") are left intact.
  const segments = s.split(/\s+[–—]\s+/);
  if (segments.length > 1 && segments[0].trim().length >= 2) s = segments[0].trim();
  return s || original;
}

/** Truncate to `max` characters on a word boundary, with a trailing ellipsis. Avoids cutting mid-word
 *  (unless the first word alone already exceeds `max`). */
export function truncateName(s: string, max: number): string {
  const t = (s ?? "").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut;
  return base.replace(/[\s,·–—-]+$/, "") + "…";
}
