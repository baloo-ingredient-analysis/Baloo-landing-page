// Mercadona client + mapper (Order M1). A second catalog source alongside Open Food Facts, for the
// Spanish own-brand (Hacendado) products OFF is thin on. Mercadona's open API gives, for every
// product, a clean brand, the EAN (our canonical_key, so a Mercadona import MERGES onto any existing
// OFF row rather than duplicating it), the complete label-order ingredient text, and high-res photos.
//
// Unofficial, undocumented, Spain-only, per-warehouse endpoint — so it can change without notice, and
// (Order M0) the legal posture for reusing retailer data in production is a HUMAN decision that gates
// shipping. This module is read-only and optional-infra: any network/shape failure returns null/[],
// never throws. See docs/MERCADONA_SOURCE_PLAN.md.

import type { OffIngredient } from "./openfoodfacts";
import { parseOffIngredients } from "./openfoodfacts";

const MERC_BASE = "https://tienda.mercadona.es/api";
const USER_AGENT = "Baloo/1.0 (https://baloo.life; ingredient analysis)";
const MERC_TIMEOUT_MS = 10_000;

// Our internal product shape (same spirit as OffProduct). Nutrition is intentionally omitted: the
// Mercadona API almost never carries the numeric panel (Order M4 pairs it with OFF by barcode).
export type MercadonaProduct = {
  ean: string;
  name: string;
  brand: string | null;
  ingredientsText: string | null;
  ingredients: OffIngredient[]; // ordered, label order preserved
  imageUrl: string | null;
  countries: string[]; // always ["spain"] — Mercadona is Spain-only; feeds the ES/UK gate
};

// A lightweight catalog listing (for the backfill walk): enough to pick Hacendado products, then
// hydrate the full one by id.
export type MercadonaListItem = { id: number; name: string };

// ── Pure mappers (unit-tested against a saved fixture) ──────────────────────────────────────────

/** OFF-style ingredient text out of Mercadona's HTML blob: strip tags, collapse whitespace, and drop
 *  a leading "Ingredientes:" label some entries carry. */
export function cleanMercadonaIngredients(html: unknown): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\s*ingredientes\s*:?\s*/i, "")
    .trim();
}

function firstPhotoUrl(photos: unknown): string | null {
  if (!Array.isArray(photos) || !photos.length) return null;
  const p = photos[0] as Record<string, unknown>;
  // Display size first (`regular` ~600px); fall back to the high-res `zoom` (~3600px). The high-res
  // packshot as a dedicated hero source is Order M2, kept separate from the display image.
  return (
    (typeof p.regular === "string" && p.regular) ||
    (typeof p.zoom === "string" && p.zoom) ||
    null
  );
}

/** Map a raw Mercadona product (from the API) into our shape. Null when it's missing the identity we
 *  need (EAN + name). The ingredient list may be empty — the importer's gate rejects that (no product
 *  without a complete ingredient list ever enters the catalog). */
export function mapMercadonaProduct(raw: unknown): MercadonaProduct | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const ean = String(r.ean ?? "").replace(/\D/g, "");
  const name = String(r.display_name ?? "").replace(/\s+/g, " ").trim();
  if (ean.length < 8 || !name) return null;

  const brand = typeof r.brand === "string" && r.brand.trim() ? r.brand.trim() : null;
  const ni = (r.nutrition_information ?? null) as Record<string, unknown> | null;
  const text = cleanMercadonaIngredients(ni?.ingredients);
  // Reuse the OFF text parser (label order preserved, inline "13%" split off, compound groups
  // flattened by comma). Names stay in Spanish here; analyseIngredients translates them to English.
  const ingredients = text ? parseOffIngredients({ ingredients_text: text }) : [];

  return {
    ean,
    name,
    brand,
    ingredientsText: text || null,
    ingredients,
    imageUrl: firstPhotoUrl(r.photos) ?? (typeof r.thumbnail === "string" ? r.thumbnail : null),
    countries: ["spain"],
  };
}

/** Collect every product listing under a category payload (handles both `categories[].products` and a
 *  flat `products`). Returns id+name so the caller can filter (e.g. to Hacendado) before hydrating. */
export function listItemsFromCategory(raw: unknown): MercadonaListItem[] {
  if (!raw || typeof raw !== "object") return [];
  const r = raw as Record<string, unknown>;
  const out: MercadonaListItem[] = [];
  const take = (p: unknown) => {
    if (!p || typeof p !== "object") return;
    const pr = p as Record<string, unknown>;
    const id = Number(pr.id);
    const name = String(pr.display_name ?? "").trim();
    if (Number.isFinite(id) && name) out.push({ id, name });
  };
  if (Array.isArray(r.categories)) for (const c of r.categories) {
    const cp = (c as Record<string, unknown>)?.products;
    if (Array.isArray(cp)) cp.forEach(take);
  }
  if (Array.isArray(r.products)) r.products.forEach(take);
  return out;
}

/** Collect every LEAF category id from the category tree (`/api/categories/`). */
export function leafCategoryIds(tree: unknown): number[] {
  const ids: number[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const children = Array.isArray(n.categories) ? n.categories : [];
    if (children.length) children.forEach(walk);
    else if (Number.isFinite(Number(n.id))) ids.push(Number(n.id));
  };
  if (tree && typeof tree === "object") {
    const results = (tree as Record<string, unknown>).results;
    if (Array.isArray(results)) results.forEach(walk);
  }
  return [...new Set(ids)];
}

// ── Network (optional-infra: null/[] on any failure) ────────────────────────────────────────────

async function mercFetch(url: string): Promise<unknown | null> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), MERC_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** One product by its Mercadona id. Null if not found or the fetch fails. (There is no public
 *  by-EAN endpoint — it 404s — so identity-by-barcode comes from the product detail's own `ean`.) */
export async function getMercadonaProductById(id: number | string): Promise<MercadonaProduct | null> {
  const raw = await mercFetch(`${MERC_BASE}/products/${encodeURIComponent(String(id))}/`);
  return raw ? mapMercadonaProduct(raw) : null;
}

/** All leaf category ids (for the backfill walk). [] on failure. */
export async function getMercadonaLeafCategoryIds(): Promise<number[]> {
  const tree = await mercFetch(`${MERC_BASE}/categories/`);
  return leafCategoryIds(tree);
}

/** Product listings in one (leaf) category. [] on failure. */
export async function getMercadonaCategoryItems(categoryId: number): Promise<MercadonaListItem[]> {
  const raw = await mercFetch(`${MERC_BASE}/categories/${categoryId}/`);
  return listItemsFromCategory(raw);
}
