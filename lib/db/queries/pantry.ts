// Pantry queries (Order PP1) — a user's private collection of SAVED PRODUCTS (product_saves).
// Distinct from saves.ts (saved LISTS). Callers own the db() null-guard and the auth check; the
// Pantry is private, so every read is scoped to one userId.

import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../index";
import { productColumns, productSaves, products, type Product } from "../schema";

export async function saveProduct(dbi: Db, userId: string, productId: string): Promise<void> {
  await dbi.insert(productSaves).values({ userId, productId }).onConflictDoNothing();
}

export async function unsaveProduct(dbi: Db, userId: string, productId: string): Promise<void> {
  await dbi
    .delete(productSaves)
    .where(and(eq(productSaves.userId, userId), eq(productSaves.productId, productId)));
}

export async function isProductSaved(dbi: Db, userId: string, productId: string): Promise<boolean> {
  const [row] = await dbi
    .select({ one: sql<number>`1` })
    .from(productSaves)
    .where(and(eq(productSaves.userId, userId), eq(productSaves.productId, productId)))
    .limit(1);
  return !!row;
}

// The Pantry tab: a user's saved products, newest-saved first. Private — always one userId.
export async function getPantry(dbi: Db, userId: string): Promise<Product[]> {
  const rows = await dbi
    .select({ product: productColumns })
    .from(productSaves)
    .innerJoin(products, eq(products.id, productSaves.productId))
    .where(eq(productSaves.userId, userId))
    .orderBy(desc(productSaves.createdAt));
  return rows.map((r) => r.product);
}
