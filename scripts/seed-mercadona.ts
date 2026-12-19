// Backfill the catalog from Mercadona (Order M3) — the Hacendado own-brand products Open Food Facts
// is thin on. Walks Mercadona's category tree, collects HACENDADO products, and imports each
// (analyse once, cache forever; a known barcode is reused, never re-analysed — and it merges onto any
// existing OFF row for the same EAN).
//
//   npm run db:seed-mercadona                 # DRY RUN — lists the Hacendado products it would import
//   npm run db:seed-mercadona -- --run        # actually import (one Claude analyse per NEW product)
//   npm run db:seed-mercadona -- --run --limit 20
//
// ⚠️  Order M0 (legal) gates running this with --run against the live catalog: reusing retailer data
//     in production is a human decision. Dry run is always safe. See docs/MERCADONA_SOURCE_PLAN.md.
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { db } from "../lib/db";
import {
  getMercadonaLeafCategoryIds,
  getMercadonaCategoryItems,
  getMercadonaProductById,
  type MercadonaListItem,
} from "../lib/mercadona";
import { importMercadonaMapped } from "../lib/mercadonaImport";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const argN = (flag: string): number | null => {
  const i = process.argv.indexOf(flag);
  if (i === -1 || i + 1 >= process.argv.length) return null;
  const n = Number(process.argv[i + 1]);
  return Number.isFinite(n) ? n : null;
};

async function collectHacendado(limit: number | null): Promise<MercadonaListItem[]> {
  const catIds = await getMercadonaLeafCategoryIds();
  console.log(`walking ${catIds.length} categories…`);
  const seen = new Set<number>();
  const out: MercadonaListItem[] = [];
  for (const cid of catIds) {
    for (const item of await getMercadonaCategoryItems(cid)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (/\bhacendado\b/i.test(item.name)) out.push(item);
    }
    if (limit && out.length >= limit) break;
    await sleep(250); // gentle on the category endpoint
  }
  return limit ? out.slice(0, limit) : out;
}

async function main() {
  const run = process.argv.includes("--run");
  const limit = argN("--limit");
  const dbi = db();
  if (!dbi) {
    console.error("DATABASE_URL not set — cannot seed.");
    process.exit(1);
  }

  const items = await collectHacendado(limit);
  console.log(`${run ? "IMPORTING" : "DRY RUN"} — ${items.length} Hacendado products\n`);

  const tally = { imported: 0, reused: 0, notFound: 0, noIngredients: 0, failed: 0 };
  let first = true;
  for (const item of items) {
    if (!first) await sleep(run ? 1200 : 300);
    first = false;

    const p = await getMercadonaProductById(item.id);
    if (!p) {
      console.log(`  [not found]  ${item.name} (#${item.id})`);
      tally.notFound++;
      continue;
    }
    if (!run) {
      const ing = p.ingredients.length;
      console.log(
        `  ${ing ? `[${ing} ingr]` : "[no ingredients]"}  ${p.name}  [EAN ${p.ean}]` +
          (ing ? `  ->  ${p.ingredients.slice(0, 3).map((i) => i.name).join(", ")}${ing > 3 ? "…" : ""}` : ""),
      );
      if (!ing) tally.noIngredients++;
      continue;
    }
    const res = await importMercadonaMapped(dbi, p);
    if (res.ok) {
      console.log(`  [${res.reused ? "reused" : "imported"}]  ${p.name}  /${res.slug}`);
      res.reused ? tally.reused++ : tally.imported++;
    } else {
      console.log(`  [failed: ${res.reason}]  ${p.name} (EAN ${p.ean})`);
      res.reason === "no_ingredients" ? tally.noIngredients++ : tally.failed++;
    }
  }

  if (run) {
    console.log(
      `\nDone. imported ${tally.imported}, reused ${tally.reused}, no-ingredients ${tally.noIngredients}, not found ${tally.notFound}, failed ${tally.failed}`,
    );
  } else {
    console.log(
      `\nDry run complete (${tally.noIngredients} had no ingredient list and would be skipped). Re-run with -- --run to import.`,
    );
  }
  process.exit(0);
}
main();
