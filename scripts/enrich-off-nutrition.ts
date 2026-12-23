// Backfill the nutrition panel on catalog rows that have a barcode but no panel yet. Mercadona imports
// land ingredients + EAN but no numeric nutrition, and some OFF rows were seeded before they had one.
// For each such row we re-fetch Open Food Facts BY BARCODE and, when OFF now carries a nutriments panel,
// write it. This fills the gap from a clean, allowed, headless source — the Ocado (Alcampo/Bonpreu)
// panel would be richer for some national brands, but that API is WAF-blocked to server-side requests
// (403) and those chains don't carry Hacendado anyway, so OFF-by-barcode is the right path here.
//
//   npm run db:enrich-off-nutrition                      # DRY RUN over all barcode rows missing a panel
//   npm run db:enrich-off-nutrition --limit=50           # DRY RUN, first 50
//   npm run db:enrich-off-nutrition --run --limit=50     # WRITE panels for the first 50
//   npm run db:enrich-off-nutrition --run                # WRITE for everything missing
//
// NOTE the flags take NO leading `-- ` and values use `=`: npm does not reliably forward `-- --flag`
// args on every shell (PowerShell drops them, silently leaving a DRY RUN), but it DOES expose them as
// npm_config_* env vars, which the arg reader below honours. Direct `npx tsx scripts/enrich-off-nutrition.ts
// --run --limit 50` also works.
//
// No Claude spend — nutrition values are copied verbatim (rule B1), never analysed. An existing panel is
// NEVER overwritten (insertNutritionIfMissing). Gentle OFF pacing; re-run-safe (a row that gets a panel
// drops out of the next run's candidate set).
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { db } from "../lib/db";
import { getProductsMissingNutrition, insertNutritionIfMissing } from "../lib/db/queries/products";
import { getOffProductByBarcode } from "../lib/openfoodfacts";

// Read flags from BOTH process.argv (direct `tsx script --run --limit 50`) AND npm config
// (`npm run db:enrich-off-nutrition --run --limit=50`). npm does NOT reliably forward `-- --flag` args
// on every shell (PowerShell drops them), but it DOES expose them as npm_config_* env vars.
function hasFlag(name: string): boolean {
  if (process.argv.includes(`--${name}`)) return true;
  const v = process.env[`npm_config_${name}`];
  return v !== undefined && v !== "false" && v !== "0";
}
function argValue(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const v = process.env[`npm_config_${name}`];
  return v !== undefined && v !== "" ? v : null;
}
function intArg(name: string, fallback: number): number {
  const raw = argValue(name);
  if (raw === null) return fallback;
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) {
    console.error(`--${name} must be a number (got "${raw}").`);
    process.exit(1);
  }
  return Math.max(1, n);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const run = hasFlag("run");
  const limit = argValue("limit") ? intArg("limit", Infinity) : Infinity;
  const delay = intArg("delay", run ? 1200 : 600); // gentle on OFF; OFF asks dumps for true bulk use

  const dbi = db();
  if (!dbi) {
    console.error("DATABASE_URL not set — cannot enrich.");
    process.exit(1);
  }

  const candidates = await getProductsMissingNutrition(dbi, isFinite(limit) ? limit : 100_000);
  console.log(`${run ? "WRITING" : "DRY RUN"} — ${candidates.length} barcode rows missing a nutrition panel\n`);

  const tally = { scanned: 0, written: 0, offHasPanel: 0, offNoPanel: 0, offMiss: 0 };
  let firstIter = true;
  for (const p of candidates) {
    if (!firstIter && delay) await sleep(delay);
    firstIter = false;
    tally.scanned++;

    const off = await getOffProductByBarcode(p.barcode);
    if (!off) {
      tally.offMiss++;
      console.log(`  [off-miss]   ${p.name} (${p.barcode})`);
      continue;
    }
    if (!off.nutrition?.nutrients?.length) {
      tally.offNoPanel++;
      console.log(`  [no-panel]   ${p.name} (${p.barcode})`);
      continue;
    }
    tally.offHasPanel++;

    if (!run) {
      console.log(`  [would-add]  ${p.name} (${p.barcode}) — ${off.nutrition.nutrients.length} nutrients, per ${off.nutrition.per}`);
      continue;
    }
    const added = await insertNutritionIfMissing(dbi, p.id, off.nutrition);
    if (added) {
      tally.written++;
      console.log(`  [added]      ${p.name} (${p.barcode}) — ${off.nutrition.nutrients.length} nutrients`);
    } else {
      console.log(`  [skipped]    ${p.name} (${p.barcode}) — already had a panel (race)`);
    }
  }

  if (run) {
    console.log(
      `\nDone. scanned ${tally.scanned}, panels written ${tally.written}, ` +
        `OFF had a panel ${tally.offHasPanel}, OFF had none ${tally.offNoPanel}, OFF miss ${tally.offMiss}.`,
    );
  } else {
    console.log(
      `\nDry run complete. ${tally.offHasPanel} of ${tally.scanned} would get a panel ` +
        `(${tally.offNoPanel} OFF has none, ${tally.offMiss} not in OFF). Re-run with --run to write.`,
    );
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
