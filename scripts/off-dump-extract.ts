// Extract catalog candidates from the Open Food Facts DATA DUMP (OFF asks heavy users to take the
// nightly dump, not hammer the search API — the name-by-name seed in seed-off.ts only ever resolved
// ~42% of names and hits OFF once per product). This streams the gzipped JSONL dump line by line,
// keeps ONLY the rows that would pass our live search gate (sold in a beta market + a COMPLETE
// ingredient list + a real EAN + a usable name), maps each with the shared `mapOffProduct`, and writes
// the mapped products to a small candidates file. It makes ZERO writes and spends NO money: no DB, no
// Claude, no OFF API. The expensive step (one Claude analysis per product) happens later, in
// seed-off-dump.ts, in batches you control.
//
//   # 1. Get the dump once (resumable; ~9 GB gzipped). Any downloader is fine, e.g.:
//   #    curl -L -o off-products.jsonl.gz https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz
//
//   npm run db:off-dump-extract --dump=<path-to>/off-products.jsonl.gz             # filter the local dump
//   npm run db:off-dump-extract --dump=<path> --max=2000                           # stop after 2000 candidates
//   npm run db:off-dump-extract --stream                                           # stream straight from OFF (no local dump)
//   npm run db:off-dump-extract --dump=<path> --out=data/off-candidates.jsonl      # custom output
//
// NOTE the flags take NO leading `-- ` and values use `=`: npm does not reliably forward `-- --flag` on
// every shell (PowerShell drops them). The arg reader honours npm_config_*. Direct
// `npx tsx scripts/off-dump-extract.ts --dump <path> --max 2000` also works.
//
// Output: one mapped OffProduct per line (JSON), ready for seed-off-dump.ts. Default output is
// ./data/off-candidates.jsonl (git-ignored). Memory stays flat — the dump is never held whole.
//
// Scale/licence notes: the dump is ODbL (share-alike) — same terms the consumer web already relies on
// (docs/OFF_CATALOG.md); legal sign-off is still required before any of it feeds a paid/B2B product.
// A columnar alternative (Parquet + DuckDB) is faster for ad-hoc filtering, but JSONL maps 1:1 onto
// `mapOffProduct` with no extra dependency, so it's the path here. See docs/OFF_CATALOG.md.
import { config } from "dotenv";
config({ path: ".env.local" });
config({ path: ".env.development.local" });

import { createReadStream, createWriteStream, existsSync, mkdirSync } from "fs";
import { dirname, resolve } from "path";
import { createGunzip } from "zlib";
import { createInterface } from "readline";
import { Readable } from "stream";
import { once } from "events";

import { mapOffProduct, BETA_MARKET_TAGS, isUsableOffName } from "../lib/openfoodfacts";

const DUMP_URL = "https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz";

// Mirror the live search gate in lib/openfoodfacts.ts `runOffSearch`, so a dump candidate is exactly a
// product search would accept: a COMPLETE ingredient list and a non-near-empty record. Keep in lockstep.
const COMPLETENESS_FLOOR = 0.35;

// Read flags from BOTH process.argv (direct `tsx script --dump x --max 2000`) AND npm config
// (`npm run db:off-dump-extract --dump=x --max=2000`). npm does NOT reliably forward `-- --flag` args on
// every shell (PowerShell drops them), but it DOES expose them as npm_config_* env vars.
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
// unbounded run (parseInt("abc") → NaN, and a NaN cap never trips the stop check).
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

// Cheap pre-filter on the raw row BEFORE the heavier `mapOffProduct` parse, so the vast majority of the
// ~3.8M rows are rejected on a few string/array checks. Returns true only for a row worth mapping.
function passesRawGate(row: Record<string, unknown>): boolean {
  // Real EAN (≥8 digits) — barcode-keyed dedup needs it, and it's the whole advantage of the dump path
  // over the no-EAN chains.
  const code = String(row.code ?? "").replace(/\D/g, "");
  if (code.length < 8) return false;

  // Sold in a beta market (Spain or UK). DIVERGENCE FROM THE LIVE GATE (deliberate): live search KEEPS
  // untagged products (unknown → don't hide, so patchily-tagged Spanish brands still surface). At dump
  // scale that would admit millions of foreign/untagged rows, so here we REQUIRE an explicit ES/UK tag.
  // We have the whole database to choose from, so taking only known-beta products is the right trade.
  const ctags = Array.isArray(row.countries_tags) ? (row.countries_tags as unknown[]).map(String) : [];
  if (!ctags.some((t) => BETA_MARKET_TAGS.includes(t))) return false;

  // A COMPLETE ingredient list (the hard guardrail — never surface a product without one) + drop
  // near-empty records.
  const states = Array.isArray(row.states_tags) ? (row.states_tags as unknown[]).map(String) : [];
  if (!states.includes("en:ingredients-completed")) return false;
  const completeness = typeof row.completeness === "number" ? row.completeness : 0;
  if (completeness < COMPLETENESS_FLOOR) return false;

  return true;
}

// ── Packshot URL reconstruction (dump rows have no computed image_front_url) ──────────────────────
// The live /api/v2 response adds image_front_url/image_url, but the raw dump row does NOT — images live
// only in a nested `images` object: a flat `front_<lang>: {rev, imgid, sizes}` (older) and/or a newer
// `selected.front.<lang>: {rev, imgid}`. We rebuild the same 400px front URL the live path would store,
// so dump-seeded products get a packshot (feeds the share-card heroes) instead of a null image.

// OFF stores images under a 3/3/3/rest path split for codes longer than 8 digits; shorter codes use the
// bare code. Matches images.openfoodfacts.org's own layout (EAN-13 "3017620422003" → "301/762/042/2003").
function offImagePath(code: string): string {
  return code.length > 8 ? code.replace(/^(\d{3})(\d{3})(\d{3})(.+)$/, "$1/$2/$3/$4") : code;
}

function revOf(container: unknown, key: string): string | null {
  if (!container || typeof container !== "object") return null;
  const entry = (container as Record<string, unknown>)[key];
  if (!entry || typeof entry !== "object") return null;
  const rev = (entry as Record<string, unknown>).rev;
  return rev !== undefined && rev !== null && `${rev}`.trim() !== "" ? `${rev}`.trim() : null;
}

// Find a front image's {lang, rev} — preferred language first, then any. lang + rev MUST come from the
// same entry (the URL is `front_<lang>.<rev>.400.jpg`).
function pickFront(images: Record<string, unknown>, preferLang: string): { lang: string; rev: string } | null {
  const order = Array.from(new Set([preferLang, "en", "es"].filter(Boolean)));
  const selected = images.selected;
  const selFront =
    selected && typeof selected === "object" ? (selected as Record<string, unknown>).front : undefined;

  // Newer "selected.front.<lang>" schema, preferred langs then any.
  for (const l of order) {
    const rev = revOf(selFront, l);
    if (rev) return { lang: l, rev };
  }
  if (selFront && typeof selFront === "object") {
    for (const k of Object.keys(selFront as Record<string, unknown>)) {
      const rev = revOf(selFront, k);
      if (rev) return { lang: k, rev };
    }
  }
  // Older flat "front_<lang>" schema, preferred langs then any.
  for (const l of order) {
    const rev = revOf(images, `front_${l}`);
    if (rev) return { lang: l, rev };
  }
  for (const k of Object.keys(images)) {
    if (k.startsWith("front_")) {
      const rev = revOf(images, k);
      if (rev) return { lang: k.slice("front_".length), rev };
    }
  }
  return null;
}

function offDumpImageUrl(row: Record<string, unknown>, barcode: string): string | null {
  const images = row.images;
  if (!images || typeof images !== "object") return null;
  const lang = typeof row.lang === "string" && row.lang.trim() ? row.lang.trim() : "en";
  const front = pickFront(images as Record<string, unknown>, lang);
  if (!front) return null;
  return `https://images.openfoodfacts.org/images/products/${offImagePath(barcode)}/front_${front.lang}.${front.rev}.400.jpg`;
}

// ── Dump input (local file or live stream), with source errors forwarded to the gunzip stream ─────
function dumpLineStream(): NodeJS.ReadableStream {
  const dumpPath = argValue("dump");
  const stream = hasFlag("stream");

  if (dumpPath) {
    const abs = resolve(dumpPath);
    if (!existsSync(abs)) {
      throw new Error(`Dump file not found: ${abs}\nPass a valid --dump <path-to-dump.jsonl[.gz]> or use --stream.`);
    }
    const raw = createReadStream(abs);
    if (!abs.endsWith(".gz")) return raw;
    const gunzip = createGunzip();
    raw.on("error", (e) => gunzip.destroy(e)); // .pipe() does NOT forward source errors
    raw.pipe(gunzip);
    return gunzip;
  }

  if (stream) {
    const gunzip = createGunzip();
    // Kick off the fetch and feed its body into gunzip; any fetch/body error tears down gunzip so the
    // readline loop's try/catch sees a single failure instead of an unhandled rejection.
    void (async () => {
      try {
        const res = await fetch(DUMP_URL, {
          headers: { "User-Agent": "Baloo/1.0 (https://baloo.life; catalog seed)" },
        });
        if (!res.ok || !res.body) throw new Error(`OFF dump fetch failed: HTTP ${res.status}`);
        const node = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
        node.on("error", (e) => gunzip.destroy(e));
        node.pipe(gunzip);
      } catch (e) {
        gunzip.destroy(e instanceof Error ? e : new Error(String(e)));
      }
    })();
    return gunzip;
  }

  throw new Error("Pass --dump <path-to-dump.jsonl[.gz]> or --stream. See the header of this file.");
}

async function main() {
  const outPath = resolve(argValue("out") ?? "data/off-candidates.jsonl");
  const max = argValue("max") ? intArg("max", Infinity) : Infinity;

  let input: NodeJS.ReadableStream;
  try {
    input = dumpLineStream();
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exit(1);
  }

  mkdirSync(dirname(outPath), { recursive: true });
  const out = createWriteStream(outPath, { encoding: "utf8" });

  const rl = createInterface({ input, crlfDelay: Infinity });
  const tally = { read: 0, raw: 0, mapped: 0, written: 0, noName: 0, noIngredients: 0, discontinued: 0, badJson: 0 };
  console.log(`Extracting ES/UK + complete-ingredient + EAN candidates → ${outPath}${isFinite(max) ? ` (max ${max})` : ""}\n`);

  try {
    for await (const line of rl) {
      if (!line) continue;
      tally.read++;
      if (tally.read % 200_000 === 0) {
        console.log(`  …read ${tally.read.toLocaleString()} rows, kept ${tally.written.toLocaleString()}`);
      }

      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        tally.badJson++;
        continue;
      }

      if (!passesRawGate(row)) continue;
      tally.raw++;

      // Authoritative guardrail check: map with the SAME mapper the import path uses, and require a
      // non-empty ingredient list — so every candidate is guaranteed to clear importOffMapped's
      // `no_ingredients` gate. A row with a complete-list state tag but no parseable text drops here.
      const off = mapOffProduct(row);
      if (!off) {
        tally.noName++;
        continue;
      }
      // Same name filter as live search (shared helper): drop "undefined"/discontinued names so a
      // dump-seeded catalog never carries a product the live flow would hide.
      if (!isUsableOffName(off.name)) {
        tally.discontinued++;
        continue;
      }
      if (!off.ingredients.length) {
        tally.noIngredients++;
        continue;
      }
      tally.mapped++;

      // Reconstruct the packshot the live path would have stored (dump rows lack image_front_url).
      if (!off.imageUrl) off.imageUrl = offDumpImageUrl(row, off.barcode);

      // Respect write backpressure so the output buffer can't grow unbounded during dense ES/UK runs.
      if (!out.write(`${JSON.stringify(off)}\n`)) await once(out, "drain");
      tally.written++;
      if (tally.written >= max) {
        rl.close();
        break;
      }
    }
  } catch (err) {
    await new Promise<void>((res) => out.end(res));
    console.error(
      `\nCouldn't read the OFF dump — it may be a partial or corrupt download. Re-download and retry.\n  (${String(err instanceof Error ? err.message : err)})`,
    );
    process.exit(1);
  }

  await new Promise<void>((res) => out.end(res));
  console.log(
    `\nDone. read ${tally.read.toLocaleString()}, passed raw gate ${tally.raw.toLocaleString()}, ` +
      `written ${tally.written.toLocaleString()} candidates ` +
      `(dropped: ${tally.noName} no-name, ${tally.discontinued} undefined/discontinued, ${tally.noIngredients} no-ingredients, ${tally.badJson} bad-json).`,
  );
  console.log(`\nNext: review ${outPath}, then seed in batches:\n  npm run db:seed-off-dump -- --limit 50        # dry run\n  npm run db:seed-off-dump -- --limit 50 --run  # import (spends Claude)`);
  process.exit(0);
}

main().catch((e) => {
  console.error(String(e instanceof Error ? e.message : e));
  process.exit(1);
});
