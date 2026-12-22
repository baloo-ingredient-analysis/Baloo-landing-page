// Proof that an extraction came from OUR /api/extract.
//
// The paste flow is two requests: /api/extract scrapes the page and hands the label to the browser,
// which posts it to /api/analyze to stream the cards. The second request used to trust whatever the
// browser sent, so anyone could write an invented product into the shared catalog and cache, or use
// the route as a free Claude proxy. Now /api/extract signs what it returns and /api/analyze only
// accepts a body whose signature matches.
//
// The key is derived from ANTHROPIC_API_KEY, which both routes already require, so there is no new
// env var to set. Rotating that key only invalidates analyses in flight.

import { createHmac, timingSafeEqual } from "crypto";
import type { Extraction } from "./schema";

export type SignedExtraction = Omit<Extraction, "ingredients_raw"> & {
  key: string;
  url: string;
  imageUrl?: string | null;
};

// Long enough for a slow phone, short enough that a token isn't a standing pass.
const MAX_AGE_MS = 60 * 60 * 1000;

function mac(x: SignedExtraction, issuedAt: number): Buffer | null {
  const secret = process.env.ANTHROPIC_API_KEY;
  if (!secret) return null;
  // Every field spelled out in a fixed order, so neither the order the client sends nor an extra
  // property can change what gets signed.
  const payload = JSON.stringify([
    issuedAt,
    x.key,
    x.url,
    x.imageUrl ?? null,
    x.product_name,
    x.retailer,
    x.ingredients_list,
    x.percentages.map((p) => [p.ingredient, p.percentage]),
    [
      x.nutrition.serving_size,
      x.nutrition.per,
      x.nutrition.nutrients.map((n) => [n.name, n.per_100g, n.per_serving, n.unit]),
    ],
  ]);
  return createHmac("sha256", `baloo-extraction:${secret}`).update(payload).digest();
}

export function signExtraction(x: SignedExtraction, now = Date.now()): string | null {
  const m = mac(x, now);
  return m ? `${now}.${m.toString("hex")}` : null;
}

export function verifyExtraction(x: SignedExtraction, token: string, now = Date.now()): boolean {
  const match = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(token);
  if (!match) return false;
  const issuedAt = Number(match[1]);
  // A minute of tolerance: the two requests can land on servers whose clocks differ slightly.
  if (issuedAt > now + 60_000 || now - issuedAt > MAX_AGE_MS) return false;
  const expected = mac(x, issuedAt);
  return !!expected && timingSafeEqual(expected, Buffer.from(match[2], "hex"));
}
