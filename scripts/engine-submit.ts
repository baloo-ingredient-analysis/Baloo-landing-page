// Send products to the shared catalogue. They appear in the app as well, and the API has no delete.
// Input: a JSON file with an array of submissions (docs/PARTNER_RECOGNITION_API.md, section 5).
// Only send data we are entitled to use. Open Food Facts products don't need this: the engine already
// reads them by barcode, and sending them again would lose their source credit.
//
//   npx tsx scripts/engine-submit.ts products.json         # DRY RUN: checks the file, sends nothing
//   npx tsx scripts/engine-submit.ts products.json --run   # send
import { readFileSync } from "node:fs";
import { config } from "dotenv";
config({ path: ".env.local" });

import { recognitionEnabled, submitProducts, SUBMIT_MAX } from "../lib/recognition/client";
import { submissionProblem } from "../lib/recognition/submission";
import type { EngineSubmission } from "../lib/recognition/types";

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Usage: npx tsx scripts/engine-submit.ts products.json [--run]");
  const list = JSON.parse(readFileSync(file, "utf8")) as EngineSubmission[];
  if (!Array.isArray(list)) throw new Error("The file must contain an array of products");

  const good = list.filter((p) => {
    const problem = submissionProblem(p);
    if (problem) console.log(`refused  ${p.barcode ?? "-"}  ${p.name ?? "-"}: ${problem}`);
    return !problem;
  });
  console.log(`${good.length} of ${list.length} can be sent`);
  if (!process.argv.includes("--run")) return console.log("DRY RUN, nothing sent");
  if (!recognitionEnabled()) throw new Error("Recognition keys not set in .env.local");

  for (let i = 0; i < good.length; i += SUBMIT_MAX) {
    const results = await submitProducts(good.slice(i, i + SUBMIT_MAX), "bulk");
    // Sending the same product again is safe, so the whole file can simply be re-run.
    if (!results) throw new Error(`No answer for products ${i + 1}-${i + SUBMIT_MAX}. Run it again.`);
    for (const r of results) console.log(`${r.status.padEnd(9)} ${r.barcode}  ${r.error ?? r.variant_id ?? ""}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
