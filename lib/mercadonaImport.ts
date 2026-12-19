// Import a Mercadona product into the catalog (Order M3) — the Hacendado path, mirroring
// `lib/offImport.ts`. Mercadona gives a structured product (clean name, brand, label-order
// ingredients, EAN), so we SKIP scrape + extract and go straight to the analysis engine: run the same
// `analyseIngredients` the paste/OFF flows use, then persist with `ingestAnalysis` (canonical_key =
// EAN). Because dedup is on barcode, a Mercadona import CONVERGES with any existing OFF row for the
// same product — one row per real product — upgrading its brand and ingredient order.
//
// Optional-infra: no DB or no ANTHROPIC_API_KEY -> a typed failure, never a throw. Order M0 (legal)
// still gates running the backfill against the live catalog. See docs/MERCADONA_SOURCE_PLAN.md.

import { getMercadonaProductById, type MercadonaProduct } from "./mercadona";
import { analyseIngredients } from "./analysis/pipeline";
import { ingestAnalysis } from "./ingest";
import { canonicalKey } from "./canonical";
import { db, type Db } from "./db";
import { getProductBySlugOrKey } from "./db/queries/products";

export type MercadonaImportResult =
  | { ok: true; slug: string; productId: string; reused: boolean }
  | { ok: false; reason: "not_found" | "no_ingredients" | "no_db" | "no_key" | "analyse_failed" };

/** Core: import an already-fetched Mercadona product. Short-circuits a known barcode (never pays to
 *  analyse twice); otherwise analyse + persist. Rejects a product with no ingredient list — the hard
 *  rule: nothing without a complete ingredient list enters the catalog. */
export async function importMercadonaMapped(
  dbi: Db,
  p: MercadonaProduct,
): Promise<MercadonaImportResult> {
  if (!p.ingredients.length) return { ok: false, reason: "no_ingredients" };

  const key = canonicalKey({ name: p.name, brand: p.brand, barcode: p.ean });

  // Already in the catalog and analysed (possibly from OFF)? Reuse it — the barcode merge means one
  // row per real product.
  const existing = await getProductBySlugOrKey(dbi, key);
  if (existing && existing.analysisStatus === "done") {
    return { ok: true, slug: existing.slug, productId: existing.id, reused: true };
  }

  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, reason: "no_key" };

  let analysis;
  try {
    analysis = await analyseIngredients({
      product_name: p.name,
      retailer: "", // Mercadona is the data source, not recorded as a buy-here retailer offer
      ingredients_list: p.ingredients.map((i) => i.name),
      percentages: p.ingredients
        .filter((i) => i.percent)
        .map((i) => ({ ingredient: i.name, percentage: i.percent! })),
    });
  } catch (err) {
    console.error("Mercadona analyse failed:", err);
    return { ok: false, reason: "analyse_failed" };
  }

  const persisted = await ingestAnalysis({
    product_name: p.name,
    brand: p.brand,
    barcode: p.ean,
    retailer: null,
    imageUrl: p.imageUrl, // Mercadona packshot → products.image_url
    ingredients: analysis.ingredients,
    product_summary: analysis.product_summary ?? null,
    nutrition: undefined, // Mercadona has no numeric panel; OFF fills it on the barcode merge (M4)
    countries: p.countries, // ["spain"] → the ES/UK gate in search
    source: "mercadona", // provenance: tags a NEW Hacendado row so it stays identifiable / removable
  });
  if (!persisted) return { ok: false, reason: "analyse_failed" };

  return { ok: true, slug: persisted.slug, productId: persisted.productId, reused: false };
}

/** Import by Mercadona product id (the backfill path). */
export async function importMercadonaById(id: number | string): Promise<MercadonaImportResult> {
  const dbi = db();
  if (!dbi) return { ok: false, reason: "no_db" };
  const p = await getMercadonaProductById(id);
  if (!p) return { ok: false, reason: "not_found" };
  return importMercadonaMapped(dbi, p);
}
