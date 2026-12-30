// Shared catalogue sync: products identified in the app reach the web's search. Two resumable steps:
//   1. pullEngineChanges  — read `catalog-changes` from the saved cursor into the `engine_products` queue.
//   2. importEngineProducts — for queued products, fetch the explained list and store it in our catalog.
// The cursor only moves once a page is stored, and a product leaves the queue only once it is imported,
// so a run that dies half-way loses nothing.
//
// Callers: /api/cron/engine-sync (needs ENGINE_SYNC=1) and scripts/engine-sync.ts (dry run by default).

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "./db";
import {
  engineProducts,
  engineSyncState,
  productColumns,
  products,
  type EngineProduct,
  type Product,
} from "./db/schema";
import { getProductById, getProductBySlugOrKey } from "./db/queries/products";
import { canonicalKey } from "./canonical";
import { ingestAnalysis, supersedeAnalysis } from "./ingest";
import { isBetaMarket, lookupOffProduct } from "./openfoodfacts";
import { adaptExplain } from "./recognition/adapt";
import { catalogChanges, explainProduct } from "./recognition/client";
import type { EngineCatalogProduct, EngineRemoval } from "./recognition/types";

const STATE_ID = "catalog";
const MAX_ATTEMPTS = 5;
const CONCURRENCY = 4; // each explain makes the engine call its model; stay gentle
const EXPLAIN_MS = 45_000; // measured 6-38s the first time a product is explained
const MIN_START_MS = 10_000; // with less time left than this, leave the product for the next run

/** Why a product should not be imported, or null when it should. */
export function skipReason(p: EngineCatalogProduct): string | null {
  if (!p.has_ingredients) return "no_ingredients"; // hard rule: no product without its full list
  if (!p.display_name?.trim()) return "no_name";
  // Bulk submissions come from us, and so far they are supermarket data nobody has cleared for display.
  if (p.first_imported_via === "bulk") return "bulk";
  return null;
}

function queueRow(p: EngineCatalogProduct) {
  const reason = skipReason(p);
  return {
    variantId: p.variant_id,
    barcodes: (p.barcodes ?? []).map((b) => b.replace(/\D/g, "")).filter((b) => b.length >= 8),
    displayName: p.display_name?.trim() || null,
    brand: p.brand?.trim() || null,
    ingredientSource: p.ingredient_source ?? null,
    status: reason ? ("skipped" as const) : ("pending" as const),
    reason,
    changedAt: new Date(p.changed_at),
  };
}

async function storeChanged(dbi: Db, list: EngineCatalogProduct[]): Promise<void> {
  if (!list.length) return;
  await dbi
    .insert(engineProducts)
    .values(list.map(queueRow))
    .onConflictDoUpdate({
      target: engineProducts.variantId,
      set: {
        barcodes: sql`excluded.barcodes`,
        displayName: sql`excluded.display_name`,
        brand: sql`excluded.brand`,
        ingredientSource: sql`excluded.ingredient_source`,
        status: sql`excluded.status`,
        reason: sql`excluded.reason`,
        attempts: 0,
        changedAt: sql`excluded.changed_at`,
      },
      // Reading the same page twice must not re-queue what is already imported.
      setWhere: sql`${engineProducts.changedAt} is distinct from excluded.changed_at`,
    });
}

/** The engine merged or deleted a product. We only drop the link: our page stays, because lists and
 *  comments may point at it. A merge hands the link over, so the surviving product isn't added twice. */
async function storeRemoved(dbi: Db, r: EngineRemoval): Promise<void> {
  const [row] = await dbi
    .update(engineProducts)
    .set({ status: "removed", reason: r.reason })
    .where(eq(engineProducts.variantId, r.variant_id))
    .returning();
  if (row?.productId && r.merged_into) {
    await dbi
      .update(engineProducts)
      .set({ productId: row.productId, imported: row.imported })
      .where(and(eq(engineProducts.variantId, r.merged_into), isNull(engineProducts.productId)));
  }
}

export type PullResult = { ok: boolean; changed: number; removed: number; complete: boolean };

export async function pullEngineChanges(
  dbi: Db,
  opts: { maxPages?: number; signal?: AbortSignal } = {},
): Promise<PullResult> {
  const [state] = await dbi.select().from(engineSyncState).where(eq(engineSyncState.id, STATE_ID));
  let cursor = state?.cursor ?? null;
  const out: PullResult = { ok: true, changed: 0, removed: 0, complete: false };

  for (let page = 0; page < (opts.maxPages ?? 10); page++) {
    const res = await catalogChanges({ cursor }, opts.signal);
    if (!res) return { ...out, ok: false };
    await storeChanged(dbi, res.products);
    for (const r of res.removed) await storeRemoved(dbi, r);
    out.changed += res.products.length;
    out.removed += res.removed.length;

    if (res.next_cursor && res.next_cursor !== cursor) {
      cursor = res.next_cursor;
      await dbi
        .insert(engineSyncState)
        .values({ id: STATE_ID, cursor })
        .onConflictDoUpdate({ target: engineSyncState.id, set: { cursor, updatedAt: sql`now()` } });
    } else if (res.has_more) {
      return { ...out, ok: false }; // more to read but no way forward: stop rather than loop
    }
    if (!res.has_more) return { ...out, complete: true };
  }
  return out;
}

async function findOurProduct(dbi: Db, row: EngineProduct): Promise<Product | null> {
  if (row.productId) return getProductById(dbi, row.productId);
  if (row.barcodes.length) {
    const [hit] = await dbi
      .select(productColumns)
      .from(products)
      .where(inArray(products.barcode, row.barcodes))
      .limit(1);
    if (hit) return hit;
  }
  return getProductBySlugOrKey(dbi, canonicalKey({ name: row.displayName ?? "", brand: row.brand }));
}

type Outcome = "imported" | "updated" | "linked" | "skipped" | "retry" | "failed" | "waiting";

/** Leave the product queued for the next run, or give up after MAX_ATTEMPTS. */
async function countAttempt(dbi: Db, row: EngineProduct, reason: string): Promise<"retry" | "failed"> {
  const attempts = row.attempts + 1;
  const failed = attempts >= MAX_ATTEMPTS;
  await dbi
    .update(engineProducts)
    .set({ attempts, status: failed ? "failed" : "pending", reason })
    .where(eq(engineProducts.variantId, row.variantId));
  return failed ? "failed" : "retry";
}

async function importOne(dbi: Db, row: EngineProduct, signal: AbortSignal): Promise<Outcome> {
  const settle = (set: Partial<typeof engineProducts.$inferInsert>) =>
    dbi.update(engineProducts).set(set).where(eq(engineProducts.variantId, row.variantId));

  const ours = await findOurProduct(dbi, row);
  if (ours?.analysisStatus === "done" && !row.imported) {
    await settle({ status: "done", productId: ours.id, reason: null });
    return "linked";
  }

  // The engine sends no photo or sales markets, so those still come from Open Food Facts.
  const barcode = row.barcodes[0] ?? null;
  const lookup = barcode ? await lookupOffProduct(barcode) : null;
  // No answer is not "not found": saving now would lose the photo and skip the market check for good.
  if (lookup && !lookup.answered) return "waiting";
  const off = lookup?.product ?? null;
  if (!ours && off && !isBetaMarket(off.countries)) {
    await settle({ status: "skipped", reason: "market" }); // search would hide it anyway
    return "skipped";
  }

  const explained = await explainProduct({ variantId: row.variantId }, signal);
  if (explained && !explained.pending_explanations && explained.ingredients?.length) {
    const analysis = adaptExplain(explained);
    // No Open Food Facts fallback: the engine sends null when those same figures contradict each other.
    const nutrition = analysis.nutrition ?? null;
    if (ours && row.imported) {
      await supersedeAnalysis(dbi, ours.id, { ...analysis, nutrition });
      await settle({ status: "done", productId: ours.id, reason: null });
      return "updated";
    }
    const saved = await ingestAnalysis({
      product_name: row.displayName!,
      brand: row.brand,
      barcode,
      imageUrl: off?.imageUrl,
      ingredients: analysis.ingredients,
      product_summary: analysis.product_summary || null,
      nutrition,
      countries: off?.countries.length ? off.countries : null,
      // Any Open Food Facts data on the page means their licence credit must show.
      source: off || row.ingredientSource === "off" ? "open_food_facts" : "baloo_app",
    });
    if (saved) {
      await settle({ status: "done", productId: saved.productId, imported: true, reason: null });
      return "imported";
    }
  }

  // A slow first explain usually succeeds next time: the engine keeps the texts it already wrote.
  return countAttempt(dbi, row, "explain_unavailable");
}

export type ImportSummary = Record<Outcome, number> & { left: number };

export async function importEngineProducts(
  dbi: Db,
  opts: { limit: number; budgetMs: number },
): Promise<ImportSummary> {
  const deadline = Date.now() + opts.budgetMs;
  const queue = await dbi
    .select()
    .from(engineProducts)
    .where(eq(engineProducts.status, "pending"))
    .orderBy(asc(engineProducts.attempts), asc(engineProducts.changedAt))
    .limit(opts.limit);

  const sum: ImportSummary = { imported: 0, updated: 0, linked: 0, skipped: 0, retry: 0, failed: 0, waiting: 0, left: 0 };
  const worker = async () => {
    for (;;) {
      const left = deadline - Date.now();
      if (left < MIN_START_MS) return;
      const row = queue.shift();
      if (!row) return;
      try {
        const outcome = await importOne(dbi, row, AbortSignal.timeout(Math.min(left, EXPLAIN_MS)));
        sum[outcome]++;
        // Open Food Facts allows only so many requests per minute. Stop here; the rest stays queued.
        if (outcome === "waiting") queue.length = 0;
      } catch (err) {
        console.error(`engine sync: ${row.variantId} failed:`, err);
        sum[await countAttempt(dbi, row, "error").catch(() => "retry" as const)]++;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const [{ n }] = await dbi
    .select({ n: sql<number>`count(*)::int` })
    .from(engineProducts)
    .where(eq(engineProducts.status, "pending"));
  sum.left = n;
  return sum;
}
