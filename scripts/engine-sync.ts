// Bring products from the shared catalogue (Igor's engine) into ours. Same code as the daily job.
//
//   npm run engine:sync                   # DRY RUN: lists what would be queued, writes nothing
//   npm run engine:sync --run --limit=20  # queue every change and import up to 20 products
//
// Flags take no leading `-- ` and values use `=` (see scripts/enrich-off-nutrition.ts).
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { db } from "../lib/db";
import { importEngineProducts, pullEngineChanges, skipReason } from "../lib/engineSync";
import { catalogChanges, recognitionEnabled } from "../lib/recognition/client";

const env = (n: string) => process.env[`npm_config_${n}`];
const run = process.argv.includes("--run") || env("run") === "true";
const limitArg = process.argv.find((a) => a.startsWith("--limit="))?.slice(8) ?? env("limit") ?? "20";
const limit = Number(limitArg);

async function dryRun() {
  let cursor: string | null = null;
  const tally: Record<string, number> = {};
  for (;;) {
    const page = await catalogChanges({ cursor });
    if (!page) throw new Error("catalog-changes did not answer");
    for (const p of page.products) {
      const verdict = skipReason(p) ?? "import";
      tally[verdict] = (tally[verdict] ?? 0) + 1;
      console.log(`${verdict.padEnd(15)} ${p.barcodes?.[0] ?? "-"}  ${p.brand ?? "-"} | ${p.display_name}`);
    }
    if (!page.has_more || !page.next_cursor || page.next_cursor === cursor) break;
    cursor = page.next_cursor;
  }
  console.log("\nDRY RUN, nothing written:", tally);
}

async function main() {
  if (!recognitionEnabled()) throw new Error("Recognition keys not set in .env.local");
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit must be a positive number (got ${limitArg})`);
  if (!run) return dryRun();
  const dbi = db();
  if (!dbi) throw new Error("DATABASE_URL not set");
  console.log("pulled", await pullEngineChanges(dbi, { maxPages: 100, signal: AbortSignal.timeout(120_000) }));
  const sum = await importEngineProducts(dbi, { limit, budgetMs: limit * 45_000 });
  console.log("imported", sum);
  if (sum.waiting) console.log("Open Food Facts stopped answering (request limit). Run it again in a minute.");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
