// Product ingestion (Order G3) — the pipeline's new job: a finished analysis becomes a
// persistent, deduplicated catalog entry. Server-only; a silent no-op when the DB isn't
// configured (optional-infra rule), and it swallows its own errors so it can never break the
// user's analysis stream (it runs inside the analyze route's after()).

import { and, eq, sql } from "drizzle-orm";
import { db, type Db } from "./db";
import {
  ingredientProfileItems,
  ingredientProfiles,
  ingredients as ingredientsTable,
  nutrition as nutritionTable,
  products as productsTable,
  type ProductSource,
} from "./db/schema";
import { upsertProductByCanonicalKey } from "./db/queries/products";
import { upsertOffer } from "./db/queries/offers";
import { canonicalKey, ingredientKey, productSlug } from "./canonical";
import { getOffImageByBarcode } from "./openfoodfacts";
import { keyForNewAnalysis } from "./analysis/reuse";
import { embedText, productEmbeddingText } from "./embeddings";
import type { Ingredient, Nutrition } from "./schema";
import { deriveTag } from "./schema";

export type IngestInput = {
  product_name: string;
  retailer?: string | null;
  url?: string | null;
  // brand/barcode strengthen the canonical_key. The paste flow has neither (name-only, as before);
  // the mobile API (v1) passes them, so a barcode scan and a URL paste of the same product still
  // converge on ONE row — but only when the identity actually matches.
  brand?: string | null;
  barcode?: string | null;
  // Product packshot (OFF image_front_url, or a mobile-engine capture). Persisted so the product page
  // and share cards can show it — and so the share-card hero can be generated from it. Best-effort:
  // null when a source has no image; a null never overwrites a packshot we already hold (see upsert).
  imageUrl?: string | null;
  ingredients: Ingredient[];
  // The label as read, in label order. Pass it when identity may rest on the name alone: it stops this
  // product being filed under a different one with the same name.
  label?: string[];
  product_summary?: string | null;
  nutrition?: Nutrition | null;
  // Sales markets (OFF countries_tags, humanised). Drives the ES/UK market gate in search. OFF-sourced
  // products carry it; the paste/retailer flows leave it null (unknown → never hidden).
  countries?: string[] | null;
  // Provenance of a NEW catalog row ("first imported through"). Defaults to user_scan (the paste flow).
  // On a merge onto an existing row the stored source is kept (see upsert), so this only tags first sight.
  source?: ProductSource;
};

export async function ingestAnalysis(
  input: IngestInput,
): Promise<{ productId: string; slug: string } | null> {
  const dbi = db();
  if (!dbi || !input.product_name || !input.ingredients?.length) return null;

  try {
    const identity = { name: input.product_name, brand: input.brand, barcode: input.barcode };
    const key = input.label
      ? await keyForNewAnalysis(dbi, { ...identity, retailer: input.retailer, ingredients: input.label })
      : canonicalKey(identity);
    if (!key) return null;
    const slug = productSlug(input.product_name, key);

    // Packshot: use the image the source gave us; otherwise, when we have a barcode, backfill it from
    // Open Food Facts (best-effort, never fatal). We already run inside after(), so this lookup is off
    // the user's path — and it gives barcoded products (mobile scans, pasted links OFF knows) a hero
    // source even when the originating flow carried no image.
    let imageUrl = input.imageUrl ?? null;
    if (!imageUrl && input.barcode) {
      try {
        imageUrl = await getOffImageByBarcode(input.barcode);
      } catch {
        /* best-effort: a missing packshot never blocks ingest */
      }
    }

    // Dedup: converge on one row per canonical_key (descriptive fields refresh on re-scan).
    const product = await upsertProductByCanonicalKey(dbi, {
      canonicalKey: key,
      slug,
      name: input.product_name,
      brand: input.brand ?? null,
      barcode: input.barcode ?? null,
      retailer: input.retailer ?? null,
      imageUrl,
      countries: input.countries ?? null,
      source: input.source ?? "user_scan",
    });

    // Record this retailer's listing as an offer (Order P1). A second retailer scanning the same
    // product converges on the same product row with a distinct offer — the dedup, live. Skip when
    // there's no retailer (OFF-sourced products, OFF2): a null/null offer is meaningless.
    if (input.retailer) {
      await upsertOffer(dbi, { productId: product.id, retailer: input.retailer, url: input.url });
    }

    // Fill the product-INDEPENDENT ingredient cache once (what_it_is reused across products).
    await cacheIngredients(dbi, input.ingredients);

    // Write the profile only if there isn't an active one yet — idempotent on re-scan.
    // (Rereformulation → superseding version is a deliberate later refinement.)
    const [existing] = await dbi
      .select({ id: ingredientProfiles.id })
      .from(ingredientProfiles)
      .where(
        and(eq(ingredientProfiles.productId, product.id), eq(ingredientProfiles.isActive, true)),
      )
      .limit(1);

    if (!existing) {
      const [profile] = await dbi
        .insert(ingredientProfiles)
        .values({
          productId: product.id,
          version: 1,
          isActive: true,
          summary: input.product_summary ?? null,
        })
        .returning();

      await dbi.insert(ingredientProfileItems).values(
        profileItemRows(profile.id, input.ingredients),
      );

      if (input.nutrition?.nutrients?.length) {
        await dbi
          .insert(nutritionTable)
          .values({
            productId: product.id,
            servingSize: input.nutrition.serving_size ?? null,
            per: input.nutrition.per ?? "100g",
            nutrients: input.nutrition.nutrients,
          })
          .onConflictDoNothing();
      }
    }

    // Mark it done only now, with the profile stored: `done` is what lets the extract short-circuit and
    // the sitemap trust this product, so it must never point at a product with no ingredients.
    await dbi
      .update(productsTable)
      .set({ analysisStatus: "done", analysedAt: sql`now()` })
      .where(eq(productsTable.id, product.id));

    // Semantic-search embedding (SS1). Best-effort: null without OPENAI_API_KEY and it swallows its
    // own errors, so it never affects the catalog write. Recomputed on re-ingest to stay fresh.
    const embedding = await embedText(
      productEmbeddingText({
        name: input.product_name,
        brand: input.brand,
        summary: input.product_summary,
        ingredientNames: input.ingredients.map((i) => i.name),
      }),
    );
    if (embedding) {
      await dbi.update(productsTable).set({ embedding }).where(eq(productsTable.id, product.id));
    }

    return { productId: product.id, slug };
  } catch (err) {
    console.error("ingestAnalysis error (ignored):", err);
    return null;
  }
}

function profileItemRows(profileId: string, list: Ingredient[]) {
  return list.map((ing, i) => ({
    profileId,
    rank: i + 1, // label order, absolute
    name: ing.name,
    percent: ing.percentage ?? null,
    role: ing.role ?? null,
    tag: deriveTag(ing), // legacy single tag, derived
    origin: ing.origin ?? null,
    processed: ing.processed ?? null,
    whyItsHere: ing.why_its_here ?? null,
    percentageNote: ing.percentage_note ?? null,
  }));
}

/** A product's label changed: store the new analysis as the next version. The old one stays in the
 *  table, inactive. All or nothing, so the product never loses its active list. Throws on failure. */
export async function supersedeAnalysis(
  dbi: Db,
  productId: string,
  input: Pick<IngestInput, "ingredients" | "product_summary" | "nutrition">,
): Promise<void> {
  if (!input.ingredients.length) throw new Error("supersedeAnalysis: empty ingredient list");
  await cacheIngredients(dbi, input.ingredients);
  await dbi.transaction(async (tx) => {
    const [latest] = await tx
      .select({ version: sql<number>`coalesce(max(${ingredientProfiles.version}), 0)::int` })
      .from(ingredientProfiles)
      .where(eq(ingredientProfiles.productId, productId));
    await tx
      .update(ingredientProfiles)
      .set({ isActive: false })
      .where(eq(ingredientProfiles.productId, productId));
    const [profile] = await tx
      .insert(ingredientProfiles)
      .values({ productId, version: latest.version + 1, summary: input.product_summary ?? null })
      .returning();
    await tx.insert(ingredientProfileItems).values(profileItemRows(profile.id, input.ingredients));

    if (input.nutrition?.nutrients?.length) {
      const panel = {
        servingSize: input.nutrition.serving_size ?? null,
        per: input.nutrition.per ?? "100g",
        nutrients: input.nutrition.nutrients,
      };
      await tx
        .insert(nutritionTable)
        .values({ productId, ...panel })
        .onConflictDoUpdate({ target: nutritionTable.productId, set: panel });
    } else {
      // The engine withdrew the panel (its figures contradict each other), so ours goes too.
      await tx.delete(nutritionTable).where(eq(nutritionTable.productId, productId));
    }
    await tx.update(productsTable).set({ analysedAt: sql`now()` }).where(eq(productsTable.id, productId));
  });
}

async function cacheIngredients(dbi: Db, list: Ingredient[]): Promise<void> {
  const seen = new Set<string>();
  const rows: {
    canonicalName: string;
    tag: Ingredient["tag"] | null;
    origin: Ingredient["origin"] | null;
    processed: Ingredient["processed"] | null;
    whatItIs: string | null;
  }[] = [];
  for (const ing of list) {
    const cn = ingredientKey(ing.name);
    if (!cn || seen.has(cn)) continue;
    seen.add(cn);
    rows.push({
      canonicalName: cn,
      tag: deriveTag(ing),
      origin: ing.origin ?? null,
      processed: ing.processed ?? null,
      whatItIs: ing.what_it_is ?? null,
    });
  }
  // First write of an ingredient wins; later products contributing the same ingredient are a
  // no-op, so the shared explanation stays stable.
  if (rows.length) await dbi.insert(ingredientsTable).values(rows).onConflictDoNothing();
}
