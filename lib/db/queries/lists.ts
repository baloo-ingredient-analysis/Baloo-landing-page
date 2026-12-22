// List queries (Order G1) — lists are the primary object of Phase 3. G4 (list pages/editor)
// consumes these; callers own the db() null-guard and, from G2 onward, the auth check that the
// acting user owns the list.

import { and, asc, desc, eq, inArray, max, notInArray, sql } from "drizzle-orm";
import type { Db } from "../index";
import {
  comments,
  listColumns,
  listItems,
  listPendingItems,
  lists,
  offers,
  profiles,
  saves,
  votes,
  productColumns,
  products,
  type List,
  type ListItem,
  type ListPendingItem,
  type Product,
} from "../schema";
import {
  computeAvailability,
  availabilityLabel,
  weightedAvailability,
  blendGeoRank,
  type AvailabilityTone,
  type ListAvailability,
} from "../../region";
import type { Region } from "../../retailers";
import { GEO_WEIGHTS } from "../../config";
import { embedText, embeddingsEnabled, listEmbeddingText } from "../../embeddings";
import { generateListMeta } from "../../listMeta";
import { isUuid } from "../../validate";

// Best-effort semantic embedding for a public list (L3). Optional-infra: a no-op without OPENAI_API_KEY,
// and any failure is swallowed — embedding a list must NEVER break creating or editing it. Awaited so a
// freshly created/edited list is searchable right away (list writes are infrequent, not a hot path).
async function embedListRow(
  dbi: Db,
  listId: string,
  title: string,
  description: string | null,
): Promise<void> {
  if (!embeddingsEnabled()) return;
  try {
    const e = await embedText(listEmbeddingText({ title, description }));
    if (e) await dbi.update(lists).set({ embedding: e }).where(eq(lists.id, listId));
  } catch {
    /* swallow — best-effort */
  }
}

export async function createList(
  dbi: Db,
  values: { ownerId: string; title: string; slug: string; description?: string; isPublic?: boolean; coverUrl?: string },
): Promise<List> {
  const [row] = await dbi
    .insert(lists)
    .values({
      ownerId: values.ownerId,
      title: values.title,
      slug: values.slug,
      description: values.description ?? null,
      isPublic: values.isPublic ?? false,
      coverUrl: values.coverUrl ?? null,
    })
    .returning(listColumns);
  await embedListRow(dbi, row.id, row.title, row.description);
  return row;
}

export async function updateList(
  dbi: Db,
  listId: string,
  patch: Partial<Pick<List, "title" | "description" | "isPublic" | "coverUrl">>,
): Promise<List | null> {
  const [row] = await dbi
    .update(lists)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(lists.id, listId))
    .returning(listColumns);
  // Re-embed only when the words we embed actually changed.
  if (row && (patch.title !== undefined || patch.description !== undefined)) {
    await embedListRow(dbi, row.id, row.title, row.description);
  }
  return row ?? null;
}

export async function deleteList(dbi: Db, listId: string): Promise<void> {
  await dbi.delete(lists).where(eq(lists.id, listId));
}

// AEO + tags: store the auto-generated controlled tags + discovery sentence on a list.
export async function setListMeta(
  dbi: Db,
  listId: string,
  meta: { tags: string[]; discovery: string },
): Promise<void> {
  await dbi.update(lists).set({ tags: meta.tags, discovery: meta.discovery }).where(eq(lists.id, listId));
}

// Generate (title + description + product names → tags + discovery) and store. Best-effort /
// optional-infra: a no-op when generation returns null. Call fire-and-forget (after()) from
// update/publish so it never slows the list flow.
export async function generateAndStoreListMeta(dbi: Db, listId: string): Promise<void> {
  const list = await getListById(dbi, listId);
  if (!list) return;
  const rows = await dbi
    .select({ name: products.name })
    .from(listItems)
    .innerJoin(products, eq(products.id, listItems.productId))
    .where(eq(listItems.listId, listId))
    .orderBy(asc(listItems.position))
    .limit(30);
  const meta = await generateListMeta({
    title: list.title,
    description: list.description,
    products: rows.map((r) => r.name),
  });
  if (meta) await setListMeta(dbi, listId, meta);
}

// Appends at the end (position = max + 1). The (list_id, product_id) unique index makes adding
// the same product twice a no-op conflict rather than a duplicate row.
export async function addListItem(
  dbi: Db,
  listId: string,
  productId: string,
  note?: string,
): Promise<ListItem | null> {
  const [{ maxPos }] = await dbi
    .select({ maxPos: max(listItems.position) })
    .from(listItems)
    .where(eq(listItems.listId, listId));
  const [row] = await dbi
    .insert(listItems)
    .values({ listId, productId, note: note ?? null, position: (maxPos ?? 0) + 1 })
    .onConflictDoNothing()
    .returning();
  await touch(dbi, listId);
  return row ?? null;
}

// Current item count for a list — used by the S4 per-list hard cap before an add.
export async function countListItems(dbi: Db, listId: string): Promise<number> {
  const [{ n }] = await dbi
    .select({ n: sql<number>`count(*)::int` })
    .from(listItems)
    .where(eq(listItems.listId, listId));
  return n ?? 0;
}

export async function removeListItem(dbi: Db, listId: string, productId: string): Promise<void> {
  await dbi
    .delete(listItems)
    .where(and(eq(listItems.listId, listId), eq(listItems.productId, productId)));
  await touch(dbi, listId);
}

export async function setListItemNote(
  dbi: Db,
  listId: string,
  productId: string,
  note: string | null,
): Promise<void> {
  await dbi
    .update(listItems)
    .set({ note })
    .where(and(eq(listItems.listId, listId), eq(listItems.productId, productId)));
  await touch(dbi, listId);
}

// Full reorder: caller sends the product ids in the desired order; positions are rewritten 1..n in ONE
// statement, so a dropped request can't leave a half-ordered list and a 250-item list costs one
// round-trip instead of 250.
export async function reorderListItems(
  dbi: Db,
  listId: string,
  orderedProductIds: string[],
): Promise<void> {
  const ids = [...new Set(orderedProductIds)];
  if (ids.length === 0) return;
  const idArray = sql`array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  await dbi.execute(sql`
    update ${listItems} set position = o.ord
    from unnest(${idArray}) with ordinality as o(product_id, ord)
    where ${listItems.listId} = ${listId} and ${listItems.productId} = o.product_id
  `);
  await touch(dbi, listId);
}

// ── Pending items (P3 analyse-and-add) ─────────────────────────────────────────────────────────
// A background OFF analysis, persisted so it survives a reload. Separate from list_items so no real
// item/count/join path is affected. Keyed by (list_id, barcode). Never public — owner-only (RLS+API).
export async function addPendingItem(
  dbi: Db,
  listId: string,
  values: { barcode: string; name: string; brand: string | null },
): Promise<ListPendingItem | null> {
  const [row] = await dbi
    .insert(listPendingItems)
    .values({ listId, barcode: values.barcode, name: values.name, brand: values.brand, status: "analysing" })
    // Re-adding the same barcode just re-arms it (e.g. a retry after a prior fail).
    .onConflictDoUpdate({
      target: [listPendingItems.listId, listPendingItems.barcode],
      set: { status: "analysing", name: values.name, brand: values.brand },
    })
    .returning();
  return row ?? null;
}

export async function getPendingItems(dbi: Db, listId: string): Promise<ListPendingItem[]> {
  return dbi
    .select()
    .from(listPendingItems)
    .where(eq(listPendingItems.listId, listId))
    .orderBy(asc(listPendingItems.createdAt));
}

export async function setPendingItemStatus(
  dbi: Db,
  listId: string,
  barcode: string,
  status: "analysing" | "failed",
): Promise<void> {
  await dbi
    .update(listPendingItems)
    .set({ status })
    .where(and(eq(listPendingItems.listId, listId), eq(listPendingItems.barcode, barcode)));
}

export async function deletePendingItem(dbi: Db, listId: string, barcode: string): Promise<void> {
  await dbi
    .delete(listPendingItems)
    .where(and(eq(listPendingItems.listId, listId), eq(listPendingItems.barcode, barcode)));
}

// The builder's "recents" strip (P3): the products this owner has most recently added to ANY of
// their lists, most-recent first, deduped to one row per product. Powers the picker before you type
// so re-adding a staple is one tap — and because they're the owner's own products, this doubles as
// "own products first". Excludes nothing; the client filters out what's already in the open list.
export async function getRecentProductsForOwner(
  dbi: Db,
  ownerId: string,
  limit = 8,
): Promise<{ id: string; name: string; brand: string | null; slug: string }[]> {
  const rows = await dbi
    .select({
      id: products.id,
      name: products.name,
      brand: products.brand,
      slug: products.slug,
      last: sql<string>`max(${listItems.createdAt})`,
    })
    .from(listItems)
    .innerJoin(lists, eq(lists.id, listItems.listId))
    .innerJoin(products, eq(products.id, listItems.productId))
    .where(eq(lists.ownerId, ownerId))
    .groupBy(products.id, products.name, products.brand, products.slug)
    .orderBy(desc(sql`max(${listItems.createdAt})`))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, name: r.name, brand: r.brand, slug: r.slug }));
}

export type ListWithItems = List & { items: (ListItem & { product: Product })[] };

export async function getListBySlug(dbi: Db, slug: string): Promise<ListWithItems | null> {
  const [list] = await dbi.select(listColumns).from(lists).where(eq(lists.slug, slug)).limit(1);
  if (!list) return null;

  const rows = await dbi
    .select({ item: listItems, product: productColumns })
    .from(listItems)
    .innerJoin(products, eq(listItems.productId, products.id))
    .where(eq(listItems.listId, list.id))
    .orderBy(asc(listItems.position));

  return { ...list, items: rows.map((r) => ({ ...r.item, product: r.product })) };
}

export async function getListsByOwner(dbi: Db, ownerId: string): Promise<List[]> {
  return dbi.select(listColumns).from(lists).where(eq(lists.ownerId, ownerId)).orderBy(desc(lists.updatedAt));
}

export async function getListById(dbi: Db, id: string): Promise<List | null> {
  if (!isUuid(id)) return null;
  const [row] = await dbi.select(listColumns).from(lists).where(eq(lists.id, id)).limit(1);
  return row ?? null;
}

// The list, only if this viewer may see it: public, or their own. Every read or write that takes a list
// id from the client goes through this, so a private list behaves as if it didn't exist.
export async function getListForViewer(
  dbi: Db,
  id: string,
  viewerId: string | null,
): Promise<List | null> {
  const list = await getListById(dbi, id);
  return list && (list.isPublic || (!!viewerId && list.ownerId === viewerId)) ? list : null;
}

// Two list signals since L8: likeCount is PUBLIC (shown on cards, ranks Popular/Explore); saveCount
// is INTERNAL (never shown publicly — feeds ranking only, and the owner's own "Saved" library).
export type ListWithCounts = List & { itemCount: number; saveCount: number; likeCount: number };

// leftJoin + groupBy aggregate (one round-trip). count(distinct …) so the two joins don't
// multiply each other; ::int because count() is a bigint (returned as a string otherwise).
const itemCountExpr = sql<number>`count(distinct ${listItems.id})::int`;
const saveCountExpr = sql<number>`count(distinct ${saves.userId})::int`;
// Likes live in the polymorphic votes table (targetType 'list'). A correlated subquery so it never
// participates in the joins/groupBy above — drop it into any list select unchanged.
const likeCountExpr = sql<number>`(select count(*)::int from ${votes} v where v.target_type = 'list' and v.target_id = ${lists.id})`;

export async function getListsByOwnerWithCounts(dbi: Db, ownerId: string): Promise<ListWithCounts[]> {
  const rows = await dbi
    .select({ list: listColumns, itemCount: itemCountExpr, saveCount: saveCountExpr, likeCount: likeCountExpr })
    .from(lists)
    .leftJoin(listItems, eq(listItems.listId, lists.id))
    .leftJoin(saves, eq(saves.listId, lists.id))
    .where(eq(lists.ownerId, ownerId))
    .groupBy(lists.id)
    .orderBy(desc(lists.updatedAt));
  return rows.map((r) => ({ ...r.list, itemCount: r.itemCount, saveCount: r.saveCount, likeCount: r.likeCount }));
}

// The profile page's read: PUBLIC lists only — private lists never appear on a profile, the
// owner's own included (owners manage everything via /lists).
export async function getPublicListsByOwnerWithCounts(
  dbi: Db,
  ownerId: string,
): Promise<ListWithCounts[]> {
  const rows = await dbi
    .select({ list: listColumns, itemCount: itemCountExpr, saveCount: saveCountExpr, likeCount: likeCountExpr })
    .from(lists)
    .leftJoin(listItems, eq(listItems.listId, lists.id))
    .leftJoin(saves, eq(saves.listId, lists.id))
    .where(and(eq(lists.ownerId, ownerId), eq(lists.isPublic, true)))
    .groupBy(lists.id)
    .orderBy(desc(lists.updatedAt));
  return rows.map((r) => ({ ...r.list, itemCount: r.itemCount, saveCount: r.saveCount, likeCount: r.likeCount }));
}

export type ListWithCountsAndOwner = ListWithCounts & { ownerHandle: string | null };

// "Popular this week" (Order G7; ranks by LIKES since L8): public lists ranked by Likes created
// in the last 7 days — Like is the PUBLIC signal (saves are private), so it's the honest ranking
// signal. Recency tie-break. Returns [] when there's no signal — the section hides rather than
// faking a ranking.
export async function getPopularListsThisWeek(
  dbi: Db,
  limit = 8,
): Promise<(ListWithCountsAndOwner & { signal: number })[]> {
  const weekAgo = sql`now() - interval '7 days'`;
  const signalExpr = sql<number>`(
    (select count(*)::int from ${votes} v where v.target_type = 'list' and v.target_id = ${lists.id} and v.created_at > ${weekAgo})
  )`;
  const rows = await dbi
    .select({
      list: listColumns,
      itemCount: sql<number>`(select count(*)::int from ${listItems} li where li.list_id = ${lists.id})`,
      saveCount: sql<number>`(select count(*)::int from ${saves} s3 where s3.list_id = ${lists.id})`,
      likeCount: likeCountExpr,
      ownerHandle: profiles.handle,
      signal: signalExpr,
    })
    .from(lists)
    .innerJoin(profiles, eq(profiles.id, lists.ownerId))
    .where(eq(lists.isPublic, true))
    .orderBy(sql`${signalExpr} desc`, desc(lists.updatedAt))
    .limit(limit);
  return rows
    .filter((r) => r.signal > 0)
    .map((r) => ({
      ...r.list,
      itemCount: r.itemCount,
      saveCount: r.saveCount,
      likeCount: r.likeCount,
      ownerHandle: r.ownerHandle,
      signal: r.signal,
    }));
}

// Sitemap (SEO): public lists only — slug + last edit as lastmod.
export async function getPublicListSitemapEntries(
  dbi: Db,
): Promise<{ slug: string; lastmod: Date }[]> {
  const rows = await dbi
    .select({ slug: lists.slug, updatedAt: lists.updatedAt })
    .from(lists)
    .where(eq(lists.isPublic, true));
  return rows.map((r) => ({ slug: r.slug, lastmod: r.updatedAt }));
}

// Public discovery feed (Order G5 expands the G4 stub with the owner handle for cards).
export async function getPublicListsRecent(dbi: Db, limit = 12): Promise<ListWithCountsAndOwner[]> {
  const rows = await dbi
    .select({
      list: listColumns,
      itemCount: itemCountExpr,
      saveCount: saveCountExpr,
      likeCount: likeCountExpr,
      ownerHandle: profiles.handle,
    })
    .from(lists)
    .leftJoin(listItems, eq(listItems.listId, lists.id))
    .leftJoin(saves, eq(saves.listId, lists.id))
    .innerJoin(profiles, eq(profiles.id, lists.ownerId))
    .where(eq(lists.isPublic, true))
    .groupBy(lists.id, profiles.handle)
    .orderBy(desc(lists.updatedAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r.list,
    itemCount: r.itemCount,
    saveCount: r.saveCount,
    likeCount: r.likeCount,
    ownerHandle: r.ownerHandle,
  }));
}

// Product → the public lists that include it (the products↔lists loop: SEO internal linking + a
// discovery path from a product page into the community). Ranked by public Likes, then recency.
// innerJoin on list_items filtered to the product; (list_id, product_id) is unique so each list
// appears once. Ownerless (S7a) lists drop out via the profiles innerJoin, like the other public reads.
export async function getPublicListsFeaturingProduct(
  dbi: Db,
  productId: string,
  limit = 6,
): Promise<ListWithCountsAndOwner[]> {
  const rows = await dbi
    .select({
      list: listColumns,
      itemCount: sql<number>`(select count(*)::int from ${listItems} li where li.list_id = ${lists.id})`,
      saveCount: sql<number>`(select count(*)::int from ${saves} s2 where s2.list_id = ${lists.id})`,
      likeCount: likeCountExpr,
      ownerHandle: profiles.handle,
    })
    .from(lists)
    .innerJoin(listItems, and(eq(listItems.listId, lists.id), eq(listItems.productId, productId)))
    .innerJoin(profiles, eq(profiles.id, lists.ownerId))
    .where(eq(lists.isPublic, true))
    .orderBy(desc(likeCountExpr), desc(lists.updatedAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r.list,
    itemCount: r.itemCount,
    saveCount: r.saveCount,
    likeCount: r.likeCount,
    ownerHandle: r.ownerHandle,
  }));
}

// Explore (Order L9) — the Discover surface: public lists ranked by a blended engagement + recency
// score. Likes are public, saves are the internal signal; both feed the score, then a gentle recency
// decay keeps fresh lists visible. When a viewer is known we EXCLUDE what already lives in their
// Following surface (/feed): their own lists and anyone they follow. Signed-out ranks everyone.
// Region soft-rank (L7) is applied by the caller via withRegionAvailability. No "search/category
// relevance" yet — no taxonomy exists; the SearchBox stays the finder until H1.
// Discover time filter (Reddit-style "top of…"): week / month scope engagement to that window; all is
// all-time with a recency decay so fresh lists still surface when the signal is thin.
export type ExploreWindow = "week" | "month" | "all";

export async function getExploreLists(
  dbi: Db,
  opts: { limit?: number; excludeOwnerIds?: string[]; window?: ExploreWindow } = {},
): Promise<ListWithCountsAndOwner[]> {
  const { limit = 24, excludeOwnerIds = [], window = "all" } = opts;
  // Engagement = likes + saves + list comments. For week/month, each count is scoped to that window;
  // all-time instead applies a gentle per-day recency decay off the last edit.
  const days = window === "week" ? 7 : window === "month" ? 30 : null;
  const since = days ? sql`and w.created_at > now() - (${days} * interval '1 day')` : sql``;
  const decay = days
    ? sql``
    : sql`- (extract(epoch from (now() - ${lists.updatedAt})) / 86400.0) * 0.5`;
  const scoreExpr = sql<number>`(
    (select count(*)::int from ${votes} w where w.target_type = 'list' and w.target_id = ${lists.id} ${since})
    + (select count(*)::int from ${saves} w where w.list_id = ${lists.id} ${since})
    + (select count(*)::int from ${comments} w where w.list_id = ${lists.id} and w.hidden_at is null ${since})
    ${decay}
  )`;
  const where =
    excludeOwnerIds.length > 0
      ? and(eq(lists.isPublic, true), notInArray(lists.ownerId, excludeOwnerIds))
      : eq(lists.isPublic, true);
  const rows = await dbi
    .select({
      list: listColumns,
      itemCount: sql<number>`(select count(*)::int from ${listItems} li where li.list_id = ${lists.id})`,
      saveCount: sql<number>`(select count(*)::int from ${saves} s2 where s2.list_id = ${lists.id})`,
      likeCount: likeCountExpr,
      ownerHandle: profiles.handle,
    })
    .from(lists)
    .innerJoin(profiles, eq(profiles.id, lists.ownerId))
    .where(where)
    .orderBy(sql`${scoreExpr} desc`, desc(lists.updatedAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r.list,
    itemCount: r.itemCount,
    saveCount: r.saveCount,
    likeCount: r.likeCount,
    ownerHandle: r.ownerHandle,
  }));
}

// ── Region availability (Order L7) ────────────────────────────────────────────────────────────
export type ListRegionInfo = ListAvailability & { label: string; tone: AvailabilityTone };

// Per list → per product → the set of retailers it's sold at (base products.retailer ∪ all
// offers.retailer). ONE query for the whole batch; aggregated in code so the retailer→region map
// stays in lib/. Empty ids → empty map.
export async function getListsRetailers(
  dbi: Db,
  listIds: string[],
): Promise<Map<string, Map<string, string[]>>> {
  const out = new Map<string, Map<string, string[]>>();
  if (listIds.length === 0) return out;
  const rows = await dbi
    .select({
      listId: listItems.listId,
      productId: listItems.productId,
      productRetailer: products.retailer,
      offerRetailer: offers.retailer,
    })
    .from(listItems)
    .innerJoin(products, eq(products.id, listItems.productId))
    .leftJoin(offers, eq(offers.productId, listItems.productId))
    .where(inArray(listItems.listId, listIds));

  for (const r of rows) {
    let perProduct = out.get(r.listId);
    if (!perProduct) out.set(r.listId, (perProduct = new Map()));
    let set = perProduct.get(r.productId);
    if (!set) perProduct.set(r.productId, (set = []));
    for (const rt of [r.productRetailer, r.offerRetailer]) {
      if (rt && !set.includes(rt)) set.push(rt);
    }
  }
  return out;
}

// Annotate already-fetched lists with their availability badge in `region`, then BLEND geo into the
// ranking (Order GR3). The incoming order is the base ranking (engagement + recency); geo enters as
// `base × (1 + λ_feed · geo)` via `blendGeoRank`, so a locally-buyable list is nudged up but a very
// popular non-local one keeps its place — interest drives ranking, geo never hard-filters (a list is
// NEVER dropped). `region` doubles as the ranking country (the `UK→GB` shim in retailerServes folds
// it). The neutral `availability` badge still comes from L7's binary `computeAvailability`.
// Additive layer over getExploreLists / getPublicListsRecent / getPopularListsThisWeek.
export async function withRegionAvailability<T extends { id: string }>(
  dbi: Db,
  rows: T[],
  region: Region,
): Promise<(T & { availability: ListRegionInfo | null })[]> {
  if (rows.length === 0) return [];
  const retailers = await getListsRetailers(dbi, rows.map((r) => r.id));
  const annotated = rows.map((row) => {
    const perProduct = retailers.get(row.id) ?? new Map<string, string[]>();
    const a = computeAvailability(perProduct, region);
    const label = availabilityLabel(a);
    const geo = weightedAvailability(perProduct, region);
    return { ...row, availability: label ? { ...a, ...label } : null, _geo: geo };
  });
  return blendGeoRank(annotated, (r) => r._geo, GEO_WEIGHTS.lambdaFeed).map(
    ({ _geo, ...row }) => row as T & { availability: ListRegionInfo | null },
  );
}

async function touch(dbi: Db, listId: string): Promise<void> {
  await dbi.update(lists).set({ updatedAt: sql`now()` }).where(eq(lists.id, listId));
}
