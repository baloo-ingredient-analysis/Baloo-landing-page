// Product queries (Order G1). All helpers take the Db instance explicitly — callers own the
// null-guard (`const dbi = db(); if (!dbi) ...`), keeping "database optional" visible at the
// call site. G3's ingestion and product page consume these.

import { and, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../index";
import { ingredientKey } from "../../canonical";
import { isUuid } from "../../validate";
import type { Nutrition } from "../../schema";
import {
  ingredients,
  ingredientProfileItems,
  ingredientProfiles,
  nutrition,
  offers,
  productColumns,
  products,
  type AnalysisStatus,
  type IngredientProfileItem,
  type NewProduct,
  type NutritionRow,
  type Product,
} from "../schema";

// THE dedup invariant: everyone ingesting the same real-world product converges on one row.
// Conflict on canonical_key refreshes the descriptive fields (name/brand/image may improve
// between scans) but never changes identity.
export async function upsertProductByCanonicalKey(
  dbi: Db,
  values: NewProduct,
): Promise<Product> {
  const [row] = await dbi
    .insert(products)
    .values(values)
    .onConflictDoUpdate({
      target: products.canonicalKey,
      set: {
        name: values.name,
        // A later scan that lacks a field must NOT wipe what an earlier one knew: a paste carries no
        // barcode, brand or sales markets. Keep the stored value when the incoming one is null; a real
        // new value still refreshes it ("may improve between scans").
        brand: sql`coalesce(excluded.brand, ${products.brand})`,
        retailer: sql`coalesce(excluded.retailer, ${products.retailer})`,
        barcode: sql`coalesce(excluded.barcode, ${products.barcode})`,
        imageUrl: sql`coalesce(excluded.image_url, ${products.imageUrl})`,
        countries: sql`coalesce(excluded.countries, ${products.countries})`,
      },
    })
    .returning(productColumns);
  return row;
}

export async function getProductBySlugOrKey(dbi: Db, slugOrKey: string): Promise<Product | null> {
  const [row] = await dbi
    .select(productColumns)
    .from(products)
    .where(or(eq(products.slug, slugOrKey), eq(products.canonicalKey, slugOrKey)))
    .limit(1);
  return row ?? null;
}

export async function getProductById(dbi: Db, id: string): Promise<Product | null> {
  if (!isUuid(id)) return null;
  const [row] = await dbi.select(productColumns).from(products).where(eq(products.id, id)).limit(1);
  return row ?? null;
}

// Analysis lifecycle (Order P2). pending → analysing → done | failed.
export async function setAnalysisStatus(
  dbi: Db,
  productId: string,
  status: AnalysisStatus,
): Promise<void> {
  await dbi.update(products).set({ analysisStatus: status }).where(eq(products.id, productId));
}

/**
 * What the background job needs to (re)analyse a product: the product plus the URL to scrape.
 * The URL comes from its offers — which is exactly why P1 put them there. Prefers the most
 * recently recorded offer that actually has a URL (backfilled offers have none).
 */
export async function getProductAnalysisTarget(
  dbi: Db,
  productId: string,
): Promise<{ product: Product; url: string } | null> {
  const product = await getProductById(dbi, productId);
  if (!product) return null;
  const [offer] = await dbi
    .select({ url: offers.url })
    .from(offers)
    .where(and(eq(offers.productId, productId), isNotNull(offers.url)))
    .orderBy(desc(offers.createdAt))
    .limit(1);
  if (!offer?.url) return null;
  return { product, url: offer.url };
}

// The product page's main read: the ACTIVE ingredient profile + its items in label order.
export async function getActiveProfileWithItems(
  dbi: Db,
  productId: string,
): Promise<{ profileId: string; version: number; items: IngredientProfileItem[] } | null> {
  const [profile] = await dbi
    .select()
    .from(ingredientProfiles)
    .where(and(eq(ingredientProfiles.productId, productId), eq(ingredientProfiles.isActive, true)))
    .limit(1);
  if (!profile) return null;

  const items = await dbi
    .select()
    .from(ingredientProfileItems)
    .where(eq(ingredientProfileItems.profileId, profile.id))
    .orderBy(ingredientProfileItems.rank);

  return { profileId: profile.id, version: profile.version, items };
}

// The discover page's "New on Baloo" strip (Order G5).
export async function getRecentProducts(dbi: Db, limit = 8): Promise<Product[]> {
  return dbi.select(productColumns).from(products).orderBy(desc(products.createdAt)).limit(limit);
}

// Sitemap (SEO): every ANALYSED product's slug + last-modified. 'done' only — a pending/placeholder
// page is thin content we don't want to invite crawlers to yet (it graduates in once analysis lands).
export async function getProductSitemapEntries(
  dbi: Db,
): Promise<{ slug: string; lastmod: Date }[]> {
  const rows = await dbi
    .select({ slug: products.slug, analysedAt: products.analysedAt, createdAt: products.createdAt })
    .from(products)
    .where(eq(products.analysisStatus, "done"));
  return rows.map((r) => ({ slug: r.slug, lastmod: r.analysedAt ?? r.createdAt }));
}

// "contains" pattern for ILIKE. % and _ are wildcards there, so a search for "100%" must escape them.
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

// Product picker search (Order G4) — powers the editor's "Add via search". Name match, newest
// first. (G5 upgrades this to full-text over brand/name + lists.)
export async function searchProducts(dbi: Db, q: string, limit = 10): Promise<Product[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  return dbi
    .select(productColumns)
    .from(products)
    .where(ilike(products.name, likePattern(term)))
    .limit(limit);
}

export async function getNutritionForProduct(dbi: Db, productId: string) {
  const [row] = await dbi.select().from(nutrition).where(eq(nutrition.productId, productId)).limit(1);
  return row ?? null;
}

// Catalog rows that have a barcode but NO nutrition panel — the set the OFF nutrition backfill can fill
// (re-fetch OFF by barcode, write its nutriments if present). Barcode-only: without it we can't look the
// product up in OFF. Newest first so a capped run touches the freshest rows.
export async function getProductsMissingNutrition(
  dbi: Db,
  limit = 100,
): Promise<{ id: string; name: string; barcode: string }[]> {
  const rows = await dbi
    .select({ id: products.id, name: products.name, barcode: products.barcode })
    .from(products)
    .leftJoin(nutrition, eq(nutrition.productId, products.id))
    .where(and(isNotNull(products.barcode), isNull(nutrition.productId)))
    .orderBy(desc(products.createdAt))
    .limit(limit);
  return rows.flatMap((r) => (r.barcode ? [{ id: r.id, name: r.name, barcode: r.barcode }] : []));
}

/** Insert a nutrition panel for a product, but NEVER overwrite one that already exists (onConflictDoNothing
 *  on the productId primary key). Values are copied verbatim — the caller passes a panel read as printed,
 *  never computed (nutrition rule B1). Returns true only when a row was actually written. */
export async function insertNutritionIfMissing(dbi: Db, productId: string, n: Nutrition): Promise<boolean> {
  if (!n.nutrients?.length) return false;
  const res = await dbi
    .insert(nutrition)
    .values({
      productId,
      servingSize: n.serving_size ?? null,
      per: n.per ?? "100g",
      nutrients: n.nutrients,
    })
    .onConflictDoNothing()
    .returning({ productId: nutrition.productId });
  return res.length > 0;
}

export type ProductPageItem = {
  name: string;
  tag: "Natural" | "Processed" | null;
  origin: "natural" | "artificial" | "unknown" | null;
  processed: "yes" | "no" | "unknown" | null;
  role: string | null;
  percent: string | null;
  whyItsHere: string | null;
  percentageNote: string | null;
  whatItIs: string | null; // joined from the shared ingredients cache
};

export type ProductPageData = {
  product: Product;
  version: number;
  summary: string | null;
  items: ProductPageItem[];
  nutrition: NutritionRow | null;
};

// One assembled read for /p/[slug]: product + active profile (version, summary) + items with the
// product-independent what_it_is merged in from the shared `ingredients` cache + nutrition.
// The item→ingredients match is done in code (via ingredientKey) rather than SQL, so the same
// normalisation used on write is used on read.
export async function getProductForPage(dbi: Db, slug: string): Promise<ProductPageData | null> {
  const product = await getProductBySlugOrKey(dbi, slug);
  if (!product) return null;

  const nutritionRow = await getNutritionForProduct(dbi, product.id);

  const [profile] = await dbi
    .select()
    .from(ingredientProfiles)
    .where(and(eq(ingredientProfiles.productId, product.id), eq(ingredientProfiles.isActive, true)))
    .limit(1);
  if (!profile) {
    return { product, version: 0, summary: null, items: [], nutrition: nutritionRow };
  }

  const itemRows = await dbi
    .select()
    .from(ingredientProfileItems)
    .where(eq(ingredientProfileItems.profileId, profile.id))
    .orderBy(ingredientProfileItems.rank);

  const keys = [...new Set(itemRows.map((r) => ingredientKey(r.name)))];
  const defs = keys.length
    ? await dbi
        .select({ canonicalName: ingredients.canonicalName, whatItIs: ingredients.whatItIs })
        .from(ingredients)
        .where(inArray(ingredients.canonicalName, keys))
    : [];
  const whatMap = new Map(defs.map((d) => [d.canonicalName, d.whatItIs]));

  const items: ProductPageItem[] = itemRows.map((r) => ({
    name: r.name,
    tag: r.tag,
    origin: r.origin,
    processed: r.processed,
    role: r.role,
    percent: r.percent,
    whyItsHere: r.whyItsHere,
    percentageNote: r.percentageNote,
    whatItIs: whatMap.get(ingredientKey(r.name)) ?? null,
  }));

  return { product, version: profile.version, summary: profile.summary, items, nutrition: nutritionRow };
}
