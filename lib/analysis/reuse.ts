// When may a stored analysis answer for a product we have just read? A barcode identifies a product by
// itself. A name does not, so for name keys the label must match too (lib/labelMatch).

import { canonicalKey, shopKey } from "../canonical";
import type { Db } from "../db";
import { getProductForPage, type ProductPageData } from "../db/queries/products";
import { sameLabel } from "../labelMatch";

export type ReadProduct = {
  name: string;
  brand?: string | null;
  barcode?: string | null;
  retailer?: string | null;
  ingredients: string[]; // the label just read, in label order
};

const names = (data: ProductPageData) => data.items.map((i) => i.name);

/** The stored product with this identity AND this label, or null: analyse it. */
export async function findReusable(dbi: Db, read: ReadProduct): Promise<ProductPageData | null> {
  const key = canonicalKey(read);
  const byBarcode = key.startsWith("barcode:");
  for (const k of [key, byBarcode ? null : shopKey(key, read.retailer)]) {
    const data = k ? await getProductForPage(dbi, k) : null;
    if (!data?.items.length || data.product.analysisStatus !== "done") continue;
    if (byBarcode || sameLabel(read.ingredients, names(data))) return data;
  }
  return null;
}

/** The key to store a new analysis under. A different product already using the name keeps it, and this
 *  one gets a key with its shop. Null: the shop is unknown or already has this name with another label,
 *  so there is no safe place for it. */
export async function keyForNewAnalysis(dbi: Db, read: ReadProduct): Promise<string | null> {
  const key = canonicalKey(read);
  if (key.startsWith("barcode:")) return key;
  const free = async (k: string) => {
    const data = await getProductForPage(dbi, k);
    return { data, ok: !data?.items.length || sameLabel(read.ingredients, names(data)) };
  };
  const base = await free(key);
  if (base.ok) return key;
  const shop = shopKey(key, read.retailer);
  // Same shop, same name: probably the same product reworded or reformulated, not a second one.
  if (!shop || shop === shopKey(key, base.data?.product.retailer)) return null;
  return (await free(shop)).ok ? shop : null;
}
