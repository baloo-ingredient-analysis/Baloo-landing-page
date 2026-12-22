// Seed the catalog from the candidates file produced by off-dump-extract.ts. Each candidate is an
// already-mapped, already-gated OffProduct (sold in a beta market, with a COMPLETE ingredient list and
// a real EAN), so this script does NO OFF API calls at all — it just runs the existing gated import
// path `importOffMapped` (analyse once with Claude, then `ingestAnalysis`, canonical_key = barcode).
// That is the ONLY difference from seed-off.ts: the product source is the local dump, not name-by-name
// OFF search. The gate, the dedup, and the per-ingredient analysis are unchanged.
//
//   npm run db:seed-off-dump                         # DRY RUN over the whole candidates file
//   npm run db:seed-off-dump --limit=50              # DRY RUN, first 50 only
//   npm run db:seed-off-dump --run --limit=50        # IMPORT the first 50 (one Claude analyse per NEW product)
//   npm run db:seed-off-dump --run                   # IMPORT everything in the file
//
// NOTE the flags take NO leading `-- ` and values use `=`: npm does not reliably forward `-- --flag` on
// every shell (PowerShell drops them, silently leaving a DRY RUN). The arg reader honours npm_config_*.
// Direct `npx tsx scripts/seed-off-dump.ts --run --limit 50` also works.
//
// Dry-run first to eyeball what lands. Already-known barcodes are reused with NO Claude call, so re-runs
// never pay twice and you can seed in small batches. Cost is the only spend: ~$0.04 per NEW product
// (one analyseIngredients on claude-sonnet-4-6; ~$40 per 1,000). Confirm the per-product figure against
// Anthropic usage after a ~20-product batch before running thousands.
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { createReadStream, existsSync } from "fs";
import { resolve } from "path";
import { createInterface } from "readline";

import { db } from "../lib/db";
import { importOffMapped } from "../lib/offImport";
import type { OffProduct } from "../lib/openfoodfacts";

const PER_PRODUCT_USD = 0.04; // ~1 analyseIngredients call on claude-sonnet-4-6; see header.

// Read flags from BOTH process.argv (direct `tsx script --run --limit 50`) AND npm config
// (`npm run db:seed-off-dump --run --limit=50`). npm does NOT reliably forward `-- --flag` args on every
// shell (PowerShell drops them), but it DOES expose them as npm_config_* env vars.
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

// Parse an integer CLI flag, exiting on a non-numeric value rather than silently falling through to an
// unbounded run (a NaN limit never trips the stop check, so `--run` would import the WHOLE file).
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

// Count non-blank lines (candidates) without holding the file in memory — for an honest cost estimate.
async function countCandidates(path: string): Promise<number> {
  let n = 0;
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) if (line.trim()) n++;
  return n;
}

async function main() {
  const run = hasFlag("run");
  const limit = argValue("limit") ? intArg("limit", Infinity) : Infinity;
  const delay = intArg("delay", 1200);
  const candidatesPath = resolve(argValue("candidates") ?? "data/off-candidates.jsonl");

  if (!existsSync(candidatesPath)) {
    console.error(
      `Candidates file not found: ${candidatesPath}\n` +
        `Run the extract step first:\n  npm run db:off-dump-extract -- --dump <path-to-dump.jsonl.gz>`,
    );
    process.exit(1);
  }

  const dbi = db();
  if (!dbi) {
    console.error("DATABASE_URL not set — cannot seed.");
    process.exit(1);
  }
  if (run && !process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY not set — cannot analyse. (Dry run works without it.)");
    process.exit(1);
  }

  // Worst-case spend is bounded by how many candidates we'll actually touch (min of the file count and
  // --limit), assuming every one is NEW. Reused products cost nothing, so the real figure is usually lower.
  const total = await countCandidates(candidatesPath);
  const willTouch = Math.min(total, limit);
  console.log(
    `${run ? "IMPORTING" : "DRY RUN"} from ${candidatesPath} — ${total} candidates in file, ` +
      `${isFinite(limit) ? `first ${limit}` : "all"}` +
      `${run ? ` → up to ~$${(willTouch * PER_PRODUCT_USD).toFixed(2)} if all ${willTouch} are new` : ""}\n`,
  );

  const rl = createInterface({ input: createReadStream(candidatesPath, { encoding: "utf8" }), crlfDelay: Infinity });
  const tally = { seen: 0, imported: 0, reused: 0, failed: 0, badJson: 0 };
  let firstIter = true;

  for await (const line of rl) {
    if (!line.trim()) continue;
    if (tally.seen >= limit) {
      rl.close();
      break;
    }

    let off: OffProduct;
    try {
      off = JSON.parse(line) as OffProduct;
    } catch {
      tally.badJson++;
      continue;
    }
    tally.seen++;

    if (!run) {
      console.log(
        `  ${off.name}${off.brand ? ` (${off.brand})` : ""}  [${off.barcode}]  — ${off.ingredients.length} ingredients`,
      );
      continue;
    }

    // Pace imports so a long batch stays gentle on the Anthropic rate limit (the DB and OFF are not hit
    // per-product here — importOffMapped only analyses + ingests a product we already mapped).
    if (!firstIter && delay) await sleep(delay);
    firstIter = false;

    const res = await importOffMapped(dbi, off);
    if (res.ok) {
      console.log(`  [${res.reused ? "reused" : "imported"}]  ${off.name}  /${res.slug}`);
      res.reused ? tally.reused++ : tally.imported++;
    } else {
      console.log(`  [failed: ${res.reason}]  ${off.name} (${off.barcode})`);
      tally.failed++;
    }
  }

  if (run) {
    console.log(`\nDone. imported ${tally.imported}, reused ${tally.reused}, failed ${tally.failed} (of ${tally.seen} seen).`);
  } else {
    console.log(`\nDry run complete — ${tally.seen} candidates would be imported. Re-run with --run to import.`);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
