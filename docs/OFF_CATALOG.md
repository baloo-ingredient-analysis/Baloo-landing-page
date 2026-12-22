# Open Food Facts catalog + search-first web

Status: **building on `feat/off-catalog`.** Why: scraping retailer sites is a dead end (tested — Tesco
and Kroger hard-block us; even reachable sites like Ocado/Target never publish the barcode; Mercadona
is postcode-gated; Lidl/Aldi don't publish ingredient pages, their data is already on OFF). So the web
stops scraping and instead **searches a catalog it fills from Open Food Facts** (and, later, the mobile
app's scans). The user searches by name ("hazelnut cream" → Nutella, Nocilla); a hit is served from the
catalog instantly; a miss is looked up in OFF, analysed once, and cached.

The **search engine already exists** (SS1–SS4: pgvector + hybrid semantic/keyword `searchAll`,
`/api/search`). The new work is the **product source**: Open Food Facts.

## Data-source model (decided with the team)
- **Ingredient truth = Open Food Facts / the shared engine**, never retailer pages (which block us,
  lack barcodes, and can be wrong anyway).
- **Barcode comes from the physical product** (the app's scan) or is already known — never from a link.
- A pasted link is at most a way to grab **name + image**, not ingredients or a barcode.
- "Available at" store links are **derived** (own-brand → its store; national brand → the main chains;
  OFF's `stores` tags), not scraped. Affiliate is de-prioritised (low value + trust cost).

## Build orders

### OFF1 — OFF client + mapper (pure, tested) — ✅ in progress
`lib/openfoodfacts.ts`: `getOffProductByBarcode(code)` + `searchOffProducts(query, limit)` over OFF's
public API (no key; descriptive User-Agent; optional-infra — any failure returns null/[]). Pure mappers
`mapOffProduct` / `mapOffNutrition` / `parseOffIngredients` normalise an OFF product into our internal
shape (barcode, name, brand, quantity, ordered ingredients + %, `Nutrition`, image, stores, countries).
Unit-tested against a fixture; verified live against a real barcode.

### OFF2 — Import an OFF product into the catalog — ✅ done
`importOffProduct(barcodeOrQuery)`: map → build the analyser input from OFF's ingredient list → run
`analyseIngredients` (reuses the existing engine, skipping scrape/extract since OFF is already
structured) → `ingestAnalysis` (canonical_key = `barcode:<code>`). Nutrition passed straight through.
Records OFF `stores` as offers where recognised. Never re-analyses a known barcode (catalog short-circuit).

### OFF3 — Wire OFF into search + a seed script — ✅ done
- On a catalog **miss**, optionally do a live OFF **name** lookup → import the top confident match →
  return it (so coverage isn't limited to what's pre-seeded).
- `scripts/seed-off.ts` (`npm run db:seed-off`): bulk-import a curated list of popular UK/ES barcodes so
  search feels full on day one. Dry-run by default; respects OFF rate limits.

### OFF4 — Search as the front door + verify + docs — ✅ done
(SearchBox OFF fallback shipped; homepage hero left as-is — a search-first hero rewrite is a design/
Jitain call, not made unilaterally. The dual-intent box already routes text search to /discover.)
Make search the primary homepage action (the dual-intent box already exists); the paste-link path
becomes the secondary "add by name/image". Verify end to end; update ARCHITECTURE.md + CHANGELOG.md.

## Search-quality layer (`feat/off-compare`)
OFF's crowd-sourced data is inconsistent (one product under many brand/name spellings, patchy country
tags, discontinued entries), so `/api/search` cleans the merged catalog+OFF result with **one set of
general, brand-agnostic filters** (no per-brand logic) — tuned against the internal **`/compare`** tool
(filtered pipeline vs raw OFF free-text vs raw OFF brand-scoped vs a paid barcode DB, BarcodeNest/Chomp).

- **Dedup** (`lib/canonical.ts` `productDedupKey`): strip size/format/case/accents, fold ES→EN label
  words, key on the **name only** (brand fields disagree), sort tokens (order-independent), drop generic
  filler and the query's own tokens. `normalizeName` drops combining diacritics (`zéro`→`zero`).
- **ES/UK market gate**: `products.countries` (migration `0011`, from OFF `countries_tags` at ingest;
  backfill `npm run db:countries`). Hide products *known* to be sold only elsewhere; keep untagged ones.
- **Rank / junk / language**: cross-group ranking by query coverage (strong OFF match can lead a weak
  catalog one, catalog wins ties); drop discontinued ("…DESCATALOGADO"); fold cross-language food nouns
  (avena/avoine/hafer→oat). Semantic distance floor `0.7 → 0.5`.
- **Tested conclusion**: for a Spain/UK beta, **free OFF + this layer beats the paid barcode DBs** —
  BarcodeNest is OFF repackaged; Chomp is US-focused and thinner on EU brands. Paying doesn't buy cleaner
  or broader data; the value is our layer on top. Revisit Chomp only for a US/mainstream push.
- A semantic result-clustering experiment was tried and removed: OFF names carry too little signal, so it
  merged distinct products (pizza flavours) without reliably folding true twins.

## Bulk seeding from the OFF data dump (built 21 Dec 2026)
The name-by-name seed (`scripts/seed-off.ts`) only resolves ~42% of names and hits the OFF API once per
product. OFF asks heavy users to take the nightly **data dump** instead
(`https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz`, ODbL). Two free, offline steps
that reuse the existing gated import — NOT a new import path, NOT a schema change:

1. **Extract** — `scripts/off-dump-extract.ts` (`npm run db:off-dump-extract --dump=<file.jsonl.gz>`,
   or `--stream` to read straight from OFF). Streams the gzipped JSONL line by line (flat memory), keeps
   only rows that would pass the live search gate — **sold in a beta market (ES/UK) + a COMPLETE
   ingredient list + a real EAN (≥8 digits) + a usable name** — maps each with the shared `mapOffProduct`,
   and writes one mapped `OffProduct` per line to `data/off-candidates.jsonl` (git-ignored). No DB, no
   Claude, no API, so it's free and repeatable. `--max N` caps output.
2. **Seed** — `scripts/seed-off-dump.ts` (`npm run db:seed-off-dump --run --limit=N`). Reads the
   candidates and runs `importOffMapped` (analyse once with Claude → `ingestAnalysis`, `canonical_key =
   barcode`). Dry-run by default; `--limit` batches; already-known barcodes are reused (never pay twice),
   so it's re-run-safe. Only spend is the Claude analysis (~$0.04 per NEW product, ~$40 per 1,000).

Flag form: pass flags WITHOUT a leading `-- ` and values with `=` (`npm run db:seed-off-dump --run --limit=50`).
npm does not reliably forward `-- --flag` args on every shell (PowerShell drops them, silently leaving a
dry run); the scripts read npm's `npm_config_*` env vars instead. Direct `npx tsx scripts/<script>.ts
--run --limit 50` also works.

Gate parity: the dump extract and the live search gate share `isUsableOffName` (drops "undefined" and
discontinued/"DESCATALOGADO" names). **Deliberate divergence:** live search KEEPS untagged products
(unknown market → don't hide), but at dump scale the extract REQUIRES an explicit ES/UK `countries_tags`
— we have the whole DB to choose from, so taking only known-beta rows keeps the candidate set tractable.
Dump rows have NO computed `image_front_url` (that's live-API only) — images live in a nested `images`
object, so the extract rebuilds the 400px front packshot URL from `front_<lang>.<rev>` (feeds share-card
heroes); `getOffImageByBarcode` still backfills anything it can't resolve.

## Notes
- **Licensing:** OFF is ODbL (share-alike). Fine for the consumer web with attribution; **legal sign-off
  before any of it feeds a paid/B2B product** (Jitain — same gate as the old P6 note).
- Everything stays optional-infra: no OFF reachability → search just serves the existing catalog.
