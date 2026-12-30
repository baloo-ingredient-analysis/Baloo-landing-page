# Baloo — Changelog

> Human-readable record of what **shipped**, newest first. Append an entry when a milestone lands
> (a phase, an order, or a notable fix) — one bullet per meaningful change, with the commit. This is
> the curated story; `git log` is the full record. Deeper "how it works" lives in
> [`ARCHITECTURE.md`](ARCHITECTURE.md); what's *planned* lives in `Baloo_Launch_Plan.md`.

## Beta hardening track (shipped to `main`, newest first)

### 30 Dec 2026 — ingredient safety: right product, full label (`fix/ingredient-safety`)
- **Wrong product (BUG-001).** A stored analysis was reused when only the name matched. Without a barcode, the label must now
  match too (`lib/labelMatch.ts`, `lib/analysis/reuse.ts`). This covers `/api/extract` and the mobile v1 API.
- A different product with a name already taken is stored under the name plus its shop. If the shop is unknown, or that shop
  already has the name with another label, the user gets the analysis and nothing is stored.
- **Missing ingredients (BUG-002).** Open Food Facts and Mercadona text kept nothing from inside brackets. Sub-ingredients,
  allergens and percentages are now kept. Fortified flour keeps the flour.
- Products already stored are not repaired by this change.

### 30 Dec 2026 — search is text only (`fix/search-copy`)
- Removed the old text about pasting supermarket links from the home page, Discover and `llms.txt`, in English and Spanish.
- The search box in the header no longer accepts links; it always searches. `/?url=` and the analysis pipeline are unchanged.

### 29 Dec 2026 — engine nutrition: no panel means no panel (`fix/engine-nutrition-null`)
- The engine now sends no nutrition when a product's figures contradict each other (Quaker porridge at 667 kcal per 100 g).
  The web filled that gap with the same wrong figures from Open Food Facts; it now shows no nutrition block, and a synced
  product loses its stored panel when the engine withdraws it.
- Retested the 40 products after Igor's fixes: no impossible percentages, no codes as names, Red Bull at 46 kcal.
- `PARTNER_RECOGNITION_API.md` updated. It says to fall back to `original_name`; we keep `canonical_name`, which is
  English when the pack is not ("rice", not "Riso").

### 24 Dec 2026 — engine percentages: label figures only (`fix/engine-label-percent-only`)
- Checked 40 varied Open Food Facts products through Igor's engine. 38 were found, all fully explained, but 432 of the
  480 percentages were estimates, some impossible. The web now shows only the figures printed on the label.
- When a figure is a share of a section ("32.8% of strawberry sauce"), the ingredient's details also give the engine's
  calculated share of the whole product (4.26%), marked as calculated.
- `PARTNER_RECOGNITION_API.md` updated to Igor's 24 Dec version. Its `allergens` field is not used on the web yet.
- Waiting on Igor: ingredient names replaced by codes ("e101i" for riboflavin), and package text read as ingredients.

### 24 Dec 2026 — shared catalogue sync, switched off (`feat/engine-catalog-sync`)
- **App products can reach web search.** `lib/engineSync.ts` reads Igor's `catalog-changes` into a queue
  (`engine_products`, migration `0021`, **not applied to the live database yet**) and imports each product with its
  explained list. Runs daily through `/api/cron/engine-sync`, or by hand with `npm run engine:sync` (dry run by default).
  Off until `ENGINE_SYNC=1` and `CRON_SECRET` are set.
- **Rules:** products the web already analysed are linked, not overwritten. A changed list becomes a new version. A
  product the engine deletes or merges keeps its web page. Products without ingredients, sold only outside Spain and
  the UK, or sent in bulk by us are left out. If Open Food Facts stops answering (its request limit came after about
  15 products), the run stops and the rest waits in the queue, so no product is saved without its photo and market.
- **Sending products:** `submitProducts` and `scripts/engine-submit.ts` (dry run by default) for `submit-products`.
  Nothing in the app calls it. The API has no delete.
- **Engine client:** one retry on `temporarily_unavailable`, half-written explanations count as a miss, figures for the
  prepared product are not shown as its own, and a percentage inside a section reads "32.8% of strawberry sauce".

### 23 Dec 2026 — engine-first barcode import, switched off (PR #42)
- **Direction (Jitain, 22 Dec):** analysis goes through Igor's engine first. This covers barcode and search-miss
  imports only; the paste flow still uses our own analysis. Nothing changes until `ENGINE_FIRST=1`.
- **Nutrition fix:** the engine sends `saturated_fat_g`, `carbs_g` and `fiber_g`; our adapter read other names and
  dropped those three rows.
- Engine imports keep the packshot and the Open Food Facts credit.
- One 25s limit covers the whole engine lookup, which leaves 35s for the fallback analysis.

### 22 Dec 2026 — project review (`chore/project-review`)
Full findings, measurements and next ideas: [`PROJECT_REVIEW_2026-12.md`](PROJECT_REVIEW_2026-12.md).
- **Database access closed (migration `0020`).** Any signed-in user could set `is_admin` on their own profile
  through Supabase's REST API. The public roles now have no privileges on our tables. Also ten
  indexes. Applied to the live database on 23 Dec 2026, and `npm run db:migrate` works again (SSL, unrecorded `0018`/`0019`).
- **Analysis streams card by card again.** First content after 0.8 s instead of 42.5 s (one product measured). The API
  was holding the whole ingredient list back; `/api/analyze` now sends the fine-grained streaming header.
- **Signed extraction.** `/api/extract` signs what it read and `/api/analyze` rejects anything else, so nobody can
  write invented labels to the catalog.
- **Other security fixes:** JSON-LD escaping, safe redirect after sign-in, private-list comments, takedowns that
  stick, nutrition-context cache key, more rate limits, no emails in logs, no `unsafe-eval` in production.
- **Fixes:** replies survive the deletion of the parent's author, the list editor reports failed saves, malformed
  ids no longer cause a 500, a failed re-analysis keeps the good one, `%` and `_` are literal in search.
- **Speed:** one shared `/api/me` read, Supabase and Sentry loaded on demand, parallel search queries, no
  embeddings in result rows, functions in London (`vercel.json`).
- **Open Food Facts credit** on product pages, and OFF imports tagged `open_food_facts`.
- **Database tests** run our real migrations on an in-memory Postgres (`lib/db/testDb.ts`).
- Security updates within current majors; unused components and queries removed.

### 22 Dec 2026 — live search repair
- **OFF search fields.** OFF renamed `brands_tags`/`countries_tags` to `brands`/`countries` on its search
  service, so our brand search and ES/UK filter failed silently with HTTP 400. Both work again, the brand
  search covers the spellings OFF files a brand under, brands no longer display as `xx:Tesco`, and a
  rejected OFF query is now logged. "casa tarradellas" went from 1 OFF result to 6, "pesto" from 6 to 12.
- **Redis fails fast.** One shared client in `lib/redis.ts` with one retry and a 1s limit. The SDK default
  cost about 4.5s per call when the database was unreachable, and search makes three calls.

### Session 18–19 Dec 2026 — catalog seeding + Mercadona source — PR #47 (merged 22 Dec, `322c362`)
- **Why:** search tested badly on a call ("pesto" → ~2 results, no ingredients) — the catalog was nearly
  empty, so cold queries fell back to live OFF. Fix = fill the catalog WIDER; the full-ingredient gate
  stays untouched (never surface a product without a complete list).
- **Live-OFF search polish.** OFF result cards now show an ingredient preview + a "From Open Food Facts ·
  tap to add" label; the live OFF call is cached (`lib/cache.ts` `cacheGetJson/SetJson`); "OFF
  unreachable" is distinguished from "no results" through `/api/search` into the Discover + list-editor UIs.
- **Seed widened 18 → 149** curated ES/UK products (`scripts/seed-off.ts`). Real run: imported 45, reused
  17, not found 87 (~42% OFF yield — OFF lacks complete lists for most ES own-brands).
- **New Mercadona (Hacendado) source** — `lib/mercadona.ts` (client+mapper), `lib/mercadonaImport.ts`,
  `scripts/seed-mercadona.ts` (`npm run db:seed-mercadona`, dry-run default), `lib/mercadona.test.ts` (6
  passing). Mercadona's open API gives clean brand + EAN + label-order ingredients + 3600px photos; the
  EAN means a Mercadona import merges onto an existing OFF row. **30 Hacendado products imported to the
  live catalog** (M0 legal call: Miquel said "risk it"). Verified on the running app — product pages
  render the full ES→EN breakdown; "vinagre" returns 11 catalog products.
- **Provenance field** — `source?` threaded through `ingestAnalysis`; `ProductSource` gained `'mercadona'`
  (text column, no migration). Mercadona rows are tagged, so the set is removable if the legal call
  reverses. (OFF imports still tag `user_scan` — a one-line follow-up now the param exists.)
- **OFF nutrition backfill (22 Dec)** — `scripts/enrich-off-nutrition.ts` (`npm run db:enrich-off-nutrition`,
  dry-run default, `--limit`, `--run`). Fills the nutrition panel on any barcoded catalog row that lacks one by
  re-fetching OFF by barcode (Mercadona imports land ingredients+EAN but no numeric panel). Never overwrites an
  existing panel; no Claude spend (values verbatim, rule B1). New query `getProductsMissingNutrition` +
  `insertNutritionIfMissing`. Chosen over Alcampo/Bonpreu (Ocado), which were DROPPED as a source: the Ocado API
  is WAF-blocked to server-side requests (403, browser-session-only) and those own-brand chains don't carry
  Hacendado, so they could never fill the gap anyway. Ran on the live catalog: 36 missing-panel rows → 8 panels
  written. Flag form: `npm run db:enrich-off-nutrition --run --limit=50` (no `-- `, values with `=`) — npm drops
  `-- --flag` on PowerShell, so all 3 new scripts also read `npm_config_*`.
- **OFF data-dump seeding path (21 Dec)** — the real fix for the ~42% name-resolution yield. Two free,
  offline steps that reuse the existing gated import unchanged: `scripts/off-dump-extract.ts`
  (`npm run db:off-dump-extract`) streams the nightly gzipped JSONL dump and writes ES/UK +
  complete-ingredient + EAN + usable-name candidates to `data/off-candidates.jsonl` (no DB/Claude/API);
  `scripts/seed-off-dump.ts` (`npm run db:seed-off-dump`) runs `importOffMapped` over them (dry-run
  default, `--limit`, paced, re-run-safe). Shared `isUsableOffName` (discontinued/"undefined" filter)
  now backs BOTH the live search gate and the dump extract. Dump rows carry no `image_front_url`, so the
  extract rebuilds the 400px front packshot URL from the nested `images` (`front_<lang>.<rev>`).
  Verified: typecheck clean, 14/14 `lib/openfoodfacts` tests pass, synthetic-dump smoke test keeps the
  right rows and drops foreign/short-EAN/undefined/discontinued. Not yet run against the real dump.

### Session 2 Nov 2026 — share-card quality pass + a real font bug — `fix/bgremove-removebg`
- **Found + fixed: list cards never loaded their fonts in the Node runtime.** `cardFonts.ts` (and the
  backdrop loader) used `fetch(new URL('./asset', import.meta.url))`, which throws in Node, so every list
  share card silently fell back to the flat `igCard` — the editorial and designed cards were not rendering
  in the running app. Both loaders now read from disk. **Confirmed on Vercel:** `main` returns HTTP 500 on
  `/api/share/list/[slug]`; the branch's preview returns 200 and renders both card types. Merging fixes all
  list share cards in production (no `outputFileTracingIncludes` needed).
- **Compositor is a bonus, designed card is the default.** A real OFF photo composited poorly (low-res,
  cropped shelf snapshot), so the gate was tightened: only a confident, complete `studio_3d` packshot
  (conf ≥ 0.75) composites; flat/cropped/cluttered/low-res fall to the always-clean designed card. The
  classifier prompt was hardened to reject cropped/cluttered/low-res shots.
- **Full-res OFF source** — `fullResOffImageUrl()` pulls OFF's `…full.jpg` instead of the `…400.jpg`
  thumbnail before bg-removal, so cutouts aren't upscaled from a thumbnail; a resolution floor
  (`MIN_CUTOUT_DIM` 500px) drops anything still too small; `db:heroes --ids` re-renders specific products.

### Session 28 Oct 2026 — hybrid compositor verified end-to-end — `fix/bgremove-removebg`
- **Compositor runs for real.** First full end-to-end hero: a real Coca-Cola Energy cutout (packaging
  intact) → remove.bg → cream-marble backdrop → stored at `lists.hero_url`. remove.bg is ~8s and **free**
  for OFF packshots (≤0.25MP → 0 credits charged).
- **Four `db:heroes` script-path bugs fixed** (only bite outside the Next.js runtime): backdrop read from
  disk on a `file:` URL (`loadBackdrop`); `lib/db/index.ts` forces `ssl:'require'` for Supabase hosts (no
  longer depends on `?sslmode=require` in the URL, which local resets drop); abort timeouts on remove.bg
  (60s) and Claude vision grading (30s); `process.exit(0)` so a finished run doesn't hang on the open pool.
- **Supabase key-rotation gotcha documented.** Keys were rotated via the Vercel integration → legacy
  anon/`service_role` JWTs disabled; a stale `eyJ…` service_role key fails Storage uploads with `signature
  verification failed`. Local fix: use the new `sb_secret_…` key. (Details in `SHARE_CARDS.md`.)

### Session 23–27 Oct 2026 — share cards, accuracy ladder, continuity — `fix/instagram-share-desktop-v9vkps`
Full checklist (what + how) in [`SESSION_SUMMARY_2026-10_SHARE_CARDS.md`](SESSION_SUMMARY_2026-10_SHARE_CARDS.md). Headlines:
- **Accuracy ladder shipped** — a Claude-vision **packshot quality detector** + a tested `planHero` ladder
  (**author cover → real clean packshot → designed no-photo card → brand**) gate what reaches the image
  model, so a credit is only spent on a genuinely clean photo and a messy-packshot list keeps an accurate
  card. The hybrid composites the **real** OFF cutout on a generated backdrop — never AI-invented packaging.
- **Full format set** — editorial card, designed no-photo card, ingredient-first product card, and all
  three ratios (feed 4:5 · story 9:16 · unfurl 1.91:1); author cover wins over a generated hero.
- **Video validated** — card → **first-frame image-to-video** (Higgsfield) keeps text crisp, ~20 credits/5s.
- **Hybrid compositor automated (28 Oct)** — `lib/sharecard/composite.ts` (sharp) places the REAL product
  cutouts (`bgRemove.ts`) on a shipped cream backdrop with contact shadows; it's now the primary hero
  renderer (generative off unless `HERO_GENERATIVE=1`), so packaging is never AI-redrawn. Detector widened
  to composite clean flat fronts too. (One open item: live-verify the Higgsfield bg-removal REST endpoint.)
- **Hardened** — reviewed ~4,900 lines, fixed 3 real bugs; typecheck + 142 tests green.
- **Continuity** — `SESSION_CONTEXT.md` (durable memory, pointed to from `CLAUDE.md`) + a standing
  "update docs before wrapping up" rule, after Notion memory turned out empty and at its free-block limit.

### Social share cards — real product heroes — `fix/instagram-share-desktop-v9vkps`
The groundwork for share cards that carry a real, presented product photo (the Jetain mockups), built in
slices. See [`SHARE_CARDS.md`](SHARE_CARDS.md).
- **Slice 1 — packshot ingestion:** `products.image_url` was defined but never populated (all 35 catalog
  products had a null packshot). Threaded `imageUrl` through every ingest path (`lib/ingest.ts`,
  `lib/offImport.ts`, the v1 mobile contract), added best-effort OFF backfill by barcode, and stopped a
  later imageless scan from wiping a good packshot (COALESCE). Backfilled the 27 existing barcoded
  products from OFF (the 8 barcode-less rows need the mobile engine's capture).
- **Slice 2 — hero storage + engine:** `products.hero_url` / `lists.hero_url` (migration `0019`);
  `lib/sharecard/` (pure, tested prompt builder + DB helpers) and `scripts/generate-heroes.ts`
  (`npm run db:heroes`) — an offline, cached "generate once" job with an injected image provider.
  Proven against Higgsfield `marketing_studio_image` (~2 credits / ~30s per render; cleans messy OFF
  shop-shelf photos into a studio still life).
- **Slice 3 — compose:** the portrait IG card (`lib/igCard.tsx`) shows the generated hero in its top band
  when `hero_url` is set, else the flat card. The full 3-format editorial card (Chromium) is the planned V2.
- **Slice 4 — packshot quality detector + fallback ladder:** the hybrid hero (real product cutout on a
  generated backdrop, so packaging text is never AI-invented — Jitain's accuracy rule) only works from a
  clean 3D packshot, and ~half the OFF catalogue is messy (flat label scans, serving-suggestion shots).
  `lib/sharecard/packshotQuality.ts` grades each packshot with one Claude vision call
  (`studio_3d`/`flat_scan`/`lifestyle`/`unusable`) and a pure, tested `planHero` ladder picks the
  strategy (`hybrid` → `flat` → `brand`). Wired as the gate (`classifyAndPlanHero`) in both share routes
  and the offline job: only a clean-3D (`hybrid`) plan reaches the image model, so messy-packshot lists
  keep their faithful flat/brand card and no credit is wasted. Optional-infra + best-effort; `--dry-run`
  stays zero-spend. The automatic hybrid *compositor* is the next slice (prototyped by hand this round,
  validated across varied lists).

### Two-axis ingredient tags (origin × processed) — `feat/two-axis-tags`
Resolved the long-pending 2-vs-3 tag decision (team, 16 Oct 2026): the single Natural/Processed badge
becomes **two independent axes** — `origin` (natural / artificial / unknown) and `processed`
(yes / no / unknown) — so an ingredient can read **Natural · Processed** (e.g. olive oil), which is the
whole literacy point (processed ≠ bad, natural ≠ unprocessed). Commit 1 (this change) lands it
end-to-end for the live paste flow, no DB migration:
- **Model + schema** (`lib/schema.ts`, `lib/prompts.ts`): the analysis model now classifies the two
  axes using the locked definitions — washing/cleaning/sorting excluded, fermentation + extraction /
  pressing / refining / etc. included, both labels explicitly **neutral** (never a judgment). The legacy
  single `tag` is now **derived** (`deriveTag`) for the catalog/cache and any surface not yet upgraded.
- **Chips** (`components/IngredientCard.tsx`): up to two quiet chips — **Natural** (green) / **Artificial**
  (neutral ink, deliberately never red) + **Processed** (amber). Tapping **Processed** reveals a short
  neutral note on what processing means — **no numbered scale** (that would be an implicit score).
  Falls back to the single derived chip for stored/legacy results. Chips wrap to their own line on mobile.
- **Engine connector** (`lib/recognition/*`): updated to Igor's new `origin_class` + `processed_class`
  fields, with a fallback that derives the two axes from the legacy `processing_tag` for null/old records.
- **Persistence** (`lib/db/schema.ts` + migration `0018`, `lib/ingest.ts`, `lib/db/queries/products.ts`,
  `lib/analysis/stored.ts`, `docs/API_CONTRACT_V1.md`): `origin` + `processed` are now their own nullable
  columns on `ingredient_profile_items` and `ingredients` (two new enums), written on ingest and read
  back on `/p/` pages, lists and the v1 API. Old rows stay null (derived `tag` still shown) until
  re-analysed — same "null until re-explained" behaviour as the engine.
- **Applied + backfilled, no legacy fallback** (team, 20 Oct 2026): migration `0018` is **applied to
  Supabase** (rewritten idempotent — safe for `db:migrate` to re-run; advisor clean). All 361 existing
  ingredient rows were backfilled with `origin`/`processed` (classified by the locked definitions: 11
  artificial, 84 unprocessed, 24 unknown-origin, 240 natural+processed). With the catalog consistent, the
  website's legacy `processing_tag` → single-tag fallback is **removed** — the two axes are the only
  source on the web (`deriveTag` is pure-from-axes; the pill shows no chip for genuinely-unknown axes;
  the product `llms.txt` exposes both axes). The `tag` column is still written (derived) pending its
  eventual retirement.

### SEO foundation — product pages become the acquisition channel — `feat/seo-foundation`
Product pages carried a title/description/OG image but none of the crawl signals search needs. Added
the full baseline, all off **one** base URL (`siteUrl()` in `lib/config.ts`, resolving
`NEXT_PUBLIC_SITE_URL` → Vercel production domain → localhost) so an **undecided domain doesn't block
it** — the code ships now against the current prod URL and flips to the real domain with one env-var
change, no redeploy of code:
- **`metadataBase`** (`app/layout.tsx`) — canonical + OG/Twitter image URLs are now absolute (they
  were resolving against localhost).
- **Canonical tags** on `/p/[slug]`, `/list/[slug]`, `/u/[handle]` (the profile canonical is the pretty
  `/@handle`, never the rewritten `/u/…`).
- **`app/sitemap.ts`** — DB-backed: static routes + every analysed product, public list, and public
  profile (58 URLs on the current catalog). ISR `revalidate = 3600`; degrades to static-only with no DB.
  `app/robots.ts` now points crawlers at it.
- **JSON-LD** on the product page (`lib/seo.ts`): schema.org `Product` + `BreadcrumbList`. Kept
  **score-free by design — no `aggregateRating`/`review`/`Offer`** (no ratings, no beta pricing); emits
  only the honest entity. Unit-tested (`lib/seo.test.ts`).
Verified against the live catalog: sitemap lists all four route kinds, product pages carry canonical +
both JSON-LD blocks with the OG-card image fallback, robots.txt advertises the sitemap. No schema
changes. **Note for the team:** hold the Search Console sitemap submission until the domain is decided,
so Google doesn't index a URL we might abandon.

### P3 — the list builder adds *any* product (analyse-and-add, async, persisted) — `feat/add-product` + `feat/list-async-add`
The builder searched the **catalog only** — you could add a product only once it had been analysed.
Now it uses the same OFF-backed `/api/search` as the homepage, so you can add **any** product, and the
slow part (a Claude analysis on a brand-new product) never blocks you. Shipped in three slices (PRs #4–#6):
- **Slice 1 — add anything.** Builder search → catalog hits add instantly; an Open Food Facts hit is
  analysed on add (`/api/off/lookup`, which now also returns `productId`) and enters the catalog.
- **Slice 2 — non-blocking + queued.** The OFF pick drops into the list immediately as an "Analysing…"
  placeholder and resolves in the background — several can run at once and the builder stays usable.
  Failure is no longer silent: the row flips to "couldn't analyse" with **Retry / Dismiss**.
- **Slice 3 — persisted across reloads.** Placeholders live in a **separate `list_pending_items` table**
  (migration `0013`, barcode-keyed, owner-only RLS) rather than making `list_items.product_id` nullable —
  so every existing item/count/join/reorder path is untouched; a pending row is never a real item, never
  public, never counted. Add an OFF pick, close the tab, and it still resolves; the editor **resumes**
  in-flight analyses on mount (`getPendingItems`). Includes a fix for a real race where the fire-and-forget
  item-save could be aborted by a quick reload (the item vanished): the save is now **confirmed before the
  placeholder is dropped**, and the pending row is kept until then, so nothing can be lost.
- **Editor controls off the top bar.** The owner's **Edit** (list page) and **Done** (editor) moved out of
  the global `SiteHeader` to sit **with the list title** (Edit beside Share; Done in the title row) — list
  controls belong with the list, not the app chrome. Merged to `main`; live in production.

### L3 — semantic search over public lists — `feat/list-search`
Lists were keyword-only; now they're **hybrid semantic + keyword**, like products. `lists.embedding`
(migration `0012`) is filled from **title + description** on create/update (`lib/db/queries/lists.ts`,
best-effort, optional-infra) and backfilled by `npm run db:list-embeddings`. `searchAll` fuses the
keyword (ILIKE) list ids with the pgvector-nearest public lists (reciprocal-rank), aggregates the
winners, and restores the fused order. Verified: "morning meal ideas" surfaces the "Best breakfast"
lists with no keyword overlap. Private lists are never embedded. Merged to `main`; live in production.

### `/compare` diagnostics + search-quality pipeline + ES/UK market gate — `feat/off-compare`
The internal **`/compare`** tool (four side-by-side views of one query — our filtered pipeline, raw OFF
free-text, raw OFF brand-scoped, and a paid barcode DB via BarcodeNest/Chomp) drove a round of search
quality work. Tested finding: for a **Spain/UK beta, free OFF + our own filtering / brand detection /
translation beats the paid barcode DBs** (BarcodeNest is OFF repackaged; Chomp is US-focused and thinner
on EU brands). One criterion applied to every product — no per-brand logic.
- **General product dedup** (`lib/canonical.ts` `productDedupKey`, `app/api/search/route.ts`): collapse
  listings of the *same* product across catalog + OFF — size/format/case/accent stripping, ES→EN label
  folding, a **name-only** key (one product stored under many brand spellings — "Nutella" as
  Nutella/Ferrero/FerreroNutella — folds to one), order-independent tokens, generic filler-word removal,
  and query-token ignore (the searched brand carries no identity for that query). Fixes a real
  `normalizeName` bug: a mid-word accent was replaced by a *space* ("zéro" → "ze ro"), breaking every
  accented Spanish/French canonical key — diacritics are now dropped ("zéro" → "zero").
- **Spain/UK market gate**: `products.countries` (migration `0011`), filled from OFF at ingest. OFF
  search + catalog search hide products *known* to be sold only in other markets (a Finnish-market Coke)
  while keeping untagged ones (unknown → not hidden). `npm run db:countries` backfills existing rows.
- **Relevance, junk & language**: cross-group ranking by query coverage (a strong OFF match can lead a
  weak catalog one; catalog wins ties, since its result is instant); drop discontinued products
  ("…DESCATALOGADO" / no disponible / …); fold cross-language food nouns (avena/avoine/hafer → oat).
  Semantic distance floor tightened `0.7 → 0.5` to cut loosely-related catalog matches.
- **Composite "base" wording** (`lib/prompts.ts`): when the label names the Base as a single made food
  it doesn't break down ("Greek Style Natural Yoghurt (Milk)"), the analysis now says so — stops a
  Processed base reading as a mystery (Luna bug #5/#15). Shared prompt, both analysis paths.
- **Housekeeping**: migration `0010` made idempotent so `db:migrate` reconciles cleanly (its tracker had
  fallen behind the live schema); **DESIGN.md** type ramp expanded to document the shipped ~10-step
  scale. A semantic result-clustering experiment was prototyped and **removed** — on OFF's inconsistent
  data it wrongly merged distinct products (Casa Tarradellas pizza flavours) without reliably folding
  true twins. Merged to `main` (PR #1); live in production.

### Open Food Facts catalog + search-first (OFF1–OFF4) — `feat/off-catalog`
- **The web stops scraping retailers and sources products from Open Food Facts.** Tested finding:
  Tesco/Kroger hard-block us, and even reachable sites (Ocado/Target) never publish the barcode, and
  Mercadona/Lidl/Aldi don't publish ingredient pages (their data is already on OFF). So: search a
  catalog filled from OFF. **OFF1** `lib/openfoodfacts.ts` — barcode + name (search-a-licious) lookup +
  pure mappers (English-preferring ingredients, canonical nutrition). **OFF2** `lib/offImport.ts` —
  map → run the existing `analyseIngredients` (skip scrape/extract) → `ingestAnalysis` (canonical_key =
  barcode; known products reused, never re-analysed). **OFF3** `/api/off/lookup` (search-miss path,
  IP-rate-limited) + `npm run db:seed-off` (bulk-import popular UK/ES products, dry-run by default).
  **OFF4** `SearchBox` offers "Analyse from Open Food Facts" on a catalog miss → product page. Verified
  live: Nutella (barcode) and Nocilla (name) imported end to end with English breakdowns; 88 tests +
  build green. ODbL — legal sign-off before any paid/B2B use. Docs: `docs/OFF_CATALOG.md`. Merged to
  `main`; live in production.

### Geo-ranking (GR1–GR4)
- Interest-first ranking with geo as a **soft multiplier** (`base × (1 + λ·geo)`), never a hard
  filter (Jitain's call). **GR1** retailer country model (`lib/retailers.ts` — ISO codes, `home`/
  `delivers`/`none` tiers, `EXTRA_RETAILER_GEO` incl. Koro; `retailerRegion` now derived, L7
  unchanged). **GR2** `weightedAvailability`/`productAvailability` two-tier geo score + `GEO_WEIGHTS`.
  **GR3** `withRegionAvailability` now blends geo into the Explore/feed ranking via `blendGeoRank`
  (`λ_feed`) instead of the old pure-`pct` sort — a locally-buyable list is nudged up, a popular
  non-local one keeps its place, nothing is dropped; the neutral availability badge is unchanged.
  **GR4** `searchAll` applies a **lighter** `λ_search` geo tiebreak to product results (country from
  Vercel geo) — relevance still decides the page. Pure math is framework-agnostic + unit-tested;
  `docs/GEO_RANKING.md`. GR5 (seed-data verify + Jitain's 3 tuning answers) still open.

### CSP enforcing (S5) — `748649a`
- The Content-Security-Policy header flipped from `-Report-Only` to **enforcing**. Report-only had run
  clean in prod (zero violations): the browser's only cross-origin is Supabase (`connect-src` derives
  its https+wss origin from `NEXT_PUBLIC_SUPABASE_URL`), and every script/style/image/font is
  same-origin, inline, or a `data:`/`blob:` URI. Verified against a production build — homepage and
  `/discover` load with no CSP violations in the console. Note in `next.config.mjs`: enabling Sentry
  Session Replay later will need `worker-src 'self' blob:`.

### Semantic search (SS1–SS4) — `5a37ae5`
- **Search by meaning, hybrid with keyword.** `products.embedding vector(1536)` + HNSW cosine index
  (migration 0010, pgvector installed like `pg_trgm`); `lib/embeddings.ts` (OpenAI
  `text-embedding-3-small` via the AI SDK, **optional-infra** — keyword-only without `OPENAI_API_KEY`);
  embed-on-ingest + `scripts/backfill-embeddings.ts` (`npm run db:embeddings`); reciprocal-rank fusion
  of semantic + keyword hits in `searchAll`; query embedded (rate-limited) in `/api/search`. Verified
  live ("milk for coffee" → the oat drink). Docs: `docs/SEMANTIC_SEARCH.md`.

### Ingredients section — `4cd81d2`
- The ingredient **list** now nests inside a collapsible **"Ingredients (N)"** toggle (Jitain — less on
  screen by default). Hero count + summary stay visible; open while a live analysis streams, collapsed
  on a cached page. Rows unchanged.

### Accessibility (WCAG AA) — `d0bf6e7`
- Contrast fixes (reduced-opacity `text-muted` → full; eyebrow pills → `text-ink/70`), heading order
  (screen-reader `<h2>`), valid `app/robots.ts`. The signature-green link contrast is left for Kat.

### Username rules — `82e4f49`
- `lib/handle.ts` as one source of truth: length 3–20, lowercase `a–z`/`0–9`/hyphen, no leading/
  trailing/doubled hyphen, reserved blocklist (routes/roles/brand), NFKC-folded. Wired into
  `/api/profile` + the welcome UI; unit-tested. `docs/USERNAME_RULES.md`.

### Mobile ↔ web API (v1) — Option 1 integration
- Web-side endpoints the mobile backend calls: `GET /api/v1/ping`, `POST /api/v1/analyse-ingredients`
  (the shared analysis engine — same prompt/schema as the site, catalog-cached on `canonical_key`),
  `POST /api/v1/find-product` (Firecrawl scrape/search backstop). **Service-key auth** (`lib/apiAuth`,
  fail-closed), per-key rate limit, shared analyse/cache core (`lib/apiV1Analysis`). Docs:
  `docs/API_CONTRACT_V1.md`, `docs/HANDOFF_FOR_IGOR.md`, `docs/ENGINE_NOTES_FOR_IGOR.md`.

### Tests — `lib/` safety net
- Vitest over the pure layer (61 tests): `canonical`, `hash`, `slug`, `region`, `retailers`, `handle`,
  `nutrition` (all the arithmetic), `embeddings`, and the search `fuseByRank`. Runs in CI.

## Shipped — Phase 3 community platform

### `profile-page` (Orders PP1–PP4) — Pinterest-style profile + product Pantry
> Merged to `main`.
- **PP1 — Product Pantry (save products):** products can now be **Saved** to a private **Pantry** (a
  collection of saved products), distinct from saving whole lists. New `product_saves` table
  (`userId`,`productId`, PK) + migration 0009 with **owner-only RLS** (private, unlike public `saves`).
  `lib/db/queries/pantry.ts` + `POST/DELETE /api/pantry` (`pantry` rate limit). New `PantryButton`
  (neutral-ink bookmark) sits on the product page **beside** "Add to my list" — both actions coexist.
- **PP2 — Profile = Pantry + Lists tabs (Pinterest-style):** `/u/[handle]` now has a **Pantry** tab
  (owner-only, private; a product grid with instant name-search) and a **Lists** tab that **unifies**
  your created lists *and* lists you saved from others, with a **Latest / Most-popular** sort. Visitors
  see only public created lists, no Pantry. `/lists` redirects signed-in users to their profile Lists tab.
- **PP3 — Create a list from the Pantry:** a "Create list" button opens a modal (name + public/private
  toggle), then the Pantry drops into a **selection mode** to tick which saved products go in ("Add N to
  list"). Reuses `createList` + `addListItem` — no new schema.
- **PP4 — Nav line-icons:** the header nav (Following / Discover / Lists / Admin) is now curated
  line-icons with the word revealed on hover/focus (always-present `aria-label`); **Lists** points at the
  owner's profile Lists tab.

- **L9 — Discover becomes Explore:** Discover is now the **Explore** surface — one ranked grid of
  public lists from people you *don't* follow (your Following lists already live at `/feed`), plus the
  "Recently analysed" product rows. The old three-section layout (Popular / Recently added / Recently
  analysed) is gone. New `getExploreLists` blends the public + internal engagement signals
  (`likeCount + saveCount`) with a recency decay, then the L7 region soft-rank re-orders by "what you
  can actually buy" — and when you're signed in it **excludes your own lists and everyone you follow**
  (reusing `getFollowingIds`), so Explore is genuinely *new* people. Search/category relevance is still
  deferred (no taxonomy yet — the SearchBox stays the finder). Verified in-browser against the dev DB:
  Explore renders ranked, the region toggle re-ranks, console clean.
- **L8 — Lists gain a public Like (Save goes private); product CTA "Add to my list":** reverses the
  L6 "Save is the one signal" decision for **lists**. A list now carries **two** signals — a **Like**
  (public, count shown, feeds Popular/Explore ranking) and a **Save** (private, into your library,
  count never shown publicly, an internal ranking signal only); you can both like and save the same
  list. **No migration** — likes reuse the already-polymorphic `votes` table (`target_type = 'list'`),
  so L8 just re-widens the two boundaries L6 narrowed (the `VOTABLE` whitelist and a hard-typed pill).
  New `LikePill` (a coloured **rose-red heart**, the one social accent — reserved off all
  ingredient/nutrition UI, see the DESIGN.md colour-rule reframe), mounted beside `SavePill` on the
  list page; `ListCard` now shows "N liked" and never a public save count; `/api/search` exposes
  `likeCount`, not the private `saveCount`; "Popular this week" ranks by likes. **Products** get no
  like/save — their one action is the renamed **"Add to my list"** CTA (`AddToList`, otherwise
  unchanged). Verified end-to-end in-browser: signed-out Like → auth gate; signed-in Like → heart fills
  `#C24C4C`, count 0→1, toggles back clean; typecheck + build green; **no schema change**.
- **S6 — Error monitoring (Sentry), wired + inert until a DSN:** so we learn a production break from
  the tool, not from a user. `@sentry/nextjs` with guarded instrumentation across all three runtimes —
  `sentry.server.config.ts`, `sentry.edge.config.ts` (middleware), and `instrumentation-client.ts`
  (browser) — each `Sentry.init` wrapped in an `if (DSN)` check, so **with no `SENTRY_DSN` it's a
  complete no-op** (same optional-infra rule as Redis/DB/email); it switches on the moment M adds the
  DSN on Vercel, no code change. `instrumentation.ts` loads the right runtime config and exports
  `onRequestError` (Server Components / route handlers / middleware); the client file exports
  `onRouterTransitionStart` (navigation errors). Session Replay off by default, `sendDefaultPii: false`
  (matches the never-leak-user-data contract). The CSP `connect-src` now derives Sentry's ingest origin
  from the public DSN (mirroring the Supabase-origin logic), so error reporting keeps working when the
  CSP flips to enforcing — and adds nothing while Sentry is off. Verified: typecheck + build green with
  no DSN set (fully inert). *Not exercised: live error capture needs a real DSN. Source-map upload
  (readable stack traces) is a later add — needs a Sentry auth token.*
- **S4 — Write rate limits + volume caps:** the S1 limiter (`lib/ratelimit.ts`) now also guards every
  per-user community write — `writeList` (30/day), `listItem` (120/min), `comment` (8/min), `follow`
  (30/min), `save` (40/min), `vote` (60/min), `report` (8/5-min) — each one line after the existing
  `requireVerifiedUser` gate, keyed by **user id** (the paid routes are keyed by IP). Deletes, edits
  and unfollows are deliberately uncapped. Plus a **hard cap** `MAX_ITEMS_PER_LIST = 250`, enforced by
  a real count (`countListItems`) **independent of Upstash** — a correctness bound, not a burst guard —
  returning a friendly 409 `list_full`. Like S1 the rate limits are **fail-open and inert until the
  Upstash vars are set** (so they're off locally and until M adds the Vercel env vars), while the
  250-item cap is always on. Verified: `checkLimit` fail-opens (allows) with no Upstash so writes are
  never blocked by the absent dep; `countListItems` returns the true count (2 on the seed list);
  typecheck + build green. *429 enforcement itself can only be exercised once Upstash is configured —
  the same reused, already-shipped S1 sliding-window mechanism.*
- **S7c — Password reset UI:** `AuthModal` had sign in / sign up / upgrade but **no "forgot
  password"**, so the Supabase reset-email template (which S3 configures) had nothing to trigger it —
  a gap that would have surfaced the moment SMTP went live. Added a **reset** mode to the modal
  (a "Forgot password?" link in sign-in → email-only form → `resetPasswordForEmail` with a neutral
  "if that email has an account…" notice that never reveals whether an address is registered), and a
  new **`/auth/reset`** page to set the new password. The reset link routes through the existing
  `/auth/callback?next=/auth/reset` — the callback now honours a **same-origin `next`** (root-relative
  only, so it can't become an open redirect), exchanging the PKCE code into a short-lived recovery
  session before landing on the form. `/auth/reset` **guards the session**: no recovery session → an
  "invalid or expired" card instead of a form that can't work. Same `emailRedirectTo`/allowlist
  dependency as S3. Verified live: the sign-in modal shows Forgot password; reset mode hides the
  password field + Google/guest and shows "Send reset link" + "Back to sign in"; the round-trip
  restores; `/auth/reset` signed-out shows the invalid-session guard; console clean, build green.
  *The actual email + the recovery `updateUser` can only be exercised once SMTP (S3) is configured —
  same limitation as S3 itself.*
- **S7a — Account deletion (GDPR right to erasure):** there was **no delete-account flow at all**, and
  the schema made adding one dangerous: every FK from `profiles` was `ON DELETE CASCADE`, so deleting
  an account would have **hard-deleted every public list that person curated** (404ing every shared
  link) and — because `comments.parent_id` cascades too — **deleted other people's replies** to them.
  Migration **0008** flips `lists.owner_id` and `comments.user_id` to **nullable + `ON DELETE SET
  NULL`** (non-destructive: constraints and nullability only). The confirmed policy is **erase the
  person, keep the community**. `lib/account/delete.ts` runs the erasure in a deliberate order —
  private lists deleted, comments scrubbed to tombstones (`body` cleared, `hiddenBy: "author"`, reusing
  the G9 pattern that keeps thread trees intact), then the Supabase auth user deleted, whose cascade
  clears profile/saves/follows/votes/activity while the two new SET NULLs preserve public lists and
  comment tombstones. `DELETE /api/account` is gated by `requireUser` (not `requireVerifiedUser` — a
  guest is a real row and must be erasable) and takes the id from the **session**, never the body.
  New `/settings` page (linked from the account menu; future home of notification prefs +
  unsubscribe) → `DeleteAccountDialog` on the L1h `Modal` shell, requiring the handle typed exactly;
  the destructive button is **ink, not a danger colour** (`processed` is classification, never a
  control, per DESIGN.md — the system has no red). RLS needed no change: `owner_id = auth.uid()` is
  never true for `NULL`, so an orphaned list is editable by nobody. Verified by a throwaway-account
  E2E script (`scripts/check-account-deletion.ts`, **13/13 checks**, self-cleaning) — notably **"the
  OTHER user's reply survives"** — plus a clean Supabase security advisor (no new findings), 401 on the
  signed-out route, and a green build. *Not exercised: the signed-in dialog click-through — the browser
  session was signed out and signing in needs credentials; the deletion logic is covered by the script.*
  **S7's unsubscribe half stays open** — there are no notification emails yet (N2), and Loops carries
  its own unsubscribe for marketing.
- **S3 — Custom SMTP (code fix + runbook; the setup itself is M's):** S3 is an account, an API key, a
  dashboard form and DNS records — none of it doable from the repo. What *was* doable turned out to
  matter: `AuthModal` called `signUp()` (and the guest→account `updateUser()`) **without
  `emailRedirectTo`**, so confirmation links fell back to the project's **Site URL**. If that's still
  `localhost:3000` — the default during dev — every production signup mails someone a **localhost
  link**, which is exactly the silent "signup breaks at launch" failure S3 exists to prevent. Both
  calls now pin `${window.location.origin}/auth/callback`, so a link works from production, a preview
  deploy or local dev and lands on the route that exchanges the PKCE code for a session. *This only
  works together with the Supabase **Redirect URLs** allowlist* — documented. Added
  [`docs/EMAIL_SETUP.md`](EMAIL_SETUP.md): the full runbook (Resend domain on a sending subdomain,
  SPF/DKIM/DMARC with a `p=none`→`quarantine`→`reject` progression, the exact Supabase SMTP fields,
  URL configuration, the auth rate-limit that bites at launch, and end-to-end verification incl.
  checking SPF/DKIM/DMARC all PASS in Gmail). Flagged along the way: **there is no password-reset UI**
  — `AuthModal` has no "forgot password", so the reset template has nothing to trigger it.
  **Not verifiable here:** the email path can't be tested until SMTP is actually configured, and I
  didn't create test accounts in Supabase to try.
- **L4 — Seed supply (tooling; content still blocked):** `scripts/seed-supply.ts` +
  `npm run db:seed-supply`. **Dry-run by default** — it prints the plan and the spend estimate and
  writes nothing until `--commit`. It creates the four official accounts and the curated lists, and
  analyses every product through the **same pipeline a user's paste uses** (Firecrawl → Claude extract
  → Claude analyse → ingest), so seeded lists carry real label-derived breakdowns rather than
  hand-written ones. Safety properties, all deliberate: **no saves/follows/votes are ever written**
  (the locked "seed supply, never fake demand" rule); accounts are created **password-less** so the
  script never handles credentials (set them in Supabase); URLs are validated against
  `SUPPORTED_RETAILERS` *before* any spend and it refuses to commit if any fail; a list's products are
  analysed *before* the list is created, so a mid-run failure leaves nothing half-built and a re-run
  retries cleanly. Verified: dry run reports 4 accounts / 4 lists / 0 products and exits without
  writing; the retailer guard rejects a Mercadona URL and accepts Tesco/Target. **Still blocked on
  M/J:** the editorial product picks per list, spend authorisation (~20 analyses), the dev-vs-prod
  target, and "Mercadona essentials" — Mercadona isn't a supported retailer, so that fifth list can't
  be built until mercadona.es joins the retailer set (Tier C).
- **L2 — Social sharing (the growth loop):** Share was a single button that called
  `navigator.share({url})` and fell back to the clipboard — on desktop, where `navigator.share`
  usually doesn't exist, that silently meant "Link copied" with no channel choice, and it never shared
  the **card image**. It now opens a **`ShareSheet`** (built on the L1h `Modal` shell, so Escape /
  backdrop-close / `role="dialog"` come free): the card preview, **WhatsApp · Telegram · X · Facebook**
  intent URLs (`lib/share.ts`, pure builders so the encoding is checkable), **Copy link**, **Save
  image**, and a native **Share…** that fetches the card, wraps it in a `File` and calls
  `navigator.share({files})` when `canShare` allows — the path that puts **Instagram in the OS sheet on
  mobile**. Surfaces without a card degrade to link-only (profiles). Reuses the existing
  `/api/og/list/[slug]` card; no new deps, routes or schema. Verified live: sheet opens through the
  Modal shell, all four channel `href`s correctly encoded with `rel="noopener noreferrer"`, card serves
  200/`image/png`, Save image has `download`, native Share… correctly hidden where `navigator.share` is
  absent, profile mount link-only, Escape closes, console clean. *(Copy-link's confirmation couldn't be
  exercised — the automated browser denies `clipboard.writeText`; the handler is unchanged from the
  shipped one.)* **Not in this slice:** a portrait/IG-optimised card, profile/product cards, and the
  product-page mount — the sheet takes any `cardPath`, so those drop in later. True one-tap IG Stories
  stays native-only (M1).
- **L1h — Modals V3 pass (per-screen port, 4 of 4) — completes the V3 design port (L1).** The three
  overlays had drifted, so they now share one shell: new `components/Modal.tsx` owns the backdrop,
  panel, Escape, backdrop-close and dialog semantics. **`ReportDialog` gained the most** — it had
  **no Escape handler at all**, and closed via `onClick`+`stopPropagation`, which fires when you press
  *inside* the panel and release on the backdrop (dragging to select text closed it under you); it now
  uses the `onMouseDown`+target-check the others already had, plus `shadow-hero`/`animate-rise`.
  `AuthModal` and the header `SearchOverlay` dropped their duplicated Escape effects. All three gained
  **`role="dialog"` + `aria-modal="true"` + `aria-labelledby`/`aria-label`** — none announced
  themselves as dialogs before. `AddToList` is an anchored popover (already Escape-aware) and was
  deliberately left out. Verified live: both reachable modals show the dialog semantics (auth's
  `aria-labelledby` resolves to its visible "Sign in" heading), Escape closes both, backdrop-press
  closes, **press-inside stays open**, console clean, build green. *`ReportDialog` needs a signed-in
  session to open, so it wasn't exercised in-browser — its behaviour now comes entirely from the shell
  proven on the other two.*
- **L1g — Profile V3 pass (per-screen port, 3 of 4):** carried L1e's editorial empty-state card to
  `/u/[handle]`. Both tabs' bare `text-sm text-muted` lines became warm cards: **Lists** empty →
  "No lists yet" + a **New list** CTA, **Saved** empty → "Nothing saved yet" with an owner variant
  ("Tap Save on any list…" + Browse lists CTA) and a visitor variant ("@handle hasn't saved any public
  lists"). Also fixed a **copy bug**: the Lists empty state addressed the profile owner in the third
  person ("@handle hasn't shared any public lists… when *they* make a list public"), but L5c 404s
  non-owners before that branch — only the owner ever sees it, so it now speaks to them directly.
  `FollowButton` already self-hides on your own profile, so no own-surface cleanup was needed.
  Verified live: visitor Saved-empty card (Playfair heading, `paper`/`rounded-2xl`, owner CTA absent),
  console clean, build green. *Owner-side variants are covered by typecheck/build + the identical L1e
  owner-branch pattern verified live earlier — the browser session had signed out, and signing in
  needs credentials.* Next: **L1h** modals.
- **L1f — Discover V3 pass (per-screen port, 2 of 4):** a consistency + DRY pass on the already-V3
  Discover screen. Extracted a shared `ProductRow` (brand-initial thumbnail + Playfair name +
  brand·retailer meta + the app's SVG chevron) and used it in both places product rows appeared —
  Discover's "Recently analysed" and `SearchBox`'s product results — so the two can't drift. The
  search **list** rows swapped their text `→` for the same `RowChevron`, so every row in the app now
  points the same way (no `→` glyphs left in results). Pure presentation; no data/route/behaviour
  change (debounce, `?q=` sync, filter pills untouched). Verified live: recently-analysed + product
  search + list search all render via the shared row with SVG chevrons, count line + filters intact,
  console clean, build green. Next: **L1g** profile · **L1h** modals.
- **L1e — Lists V3 pass (per-screen port, 1 of 4):** brought the Lists surfaces up to the L1c
  editorial bar. List-detail item rows drop the `01` zero-pad for a plain Playfair `1,2,3` (matches
  `IngredientRow`); **own-list cleanup** (Jitain's V3 note) hides the redundant "by @you" line
  (now "Your list") and the Save pill on your own list (Share + Edit stay); the empty state becomes a
  warm card that **leads with an *Add product* CTA** for the owner and a calm line for everyone else.
  `/lists`' three guidance states (signed-out / handle-pending / empty) became editorial empty-state
  cards with a Playfair line + the right primary action. `ListCover`'s stale "gradient" comment fixed
  (flat tints since L1a); `ListCard` already read V3, left as-is. Verified live across owner /
  non-owner / owner-empty / non-owner-empty (throwaway list created + deleted), grid intact, console
  clean, build green. Next per-screen passes: **L1f** discover · **L1g** profile · **L1h** modals.
- **L1d-2 — header search overlay (design port, slice 4b):** "search is the homepage" is now reachable
  from every page. A compact search trigger in the shell bar (hidden on `/`, where the hero box already
  is; `/` key opens it anywhere) opens a dual-intent overlay (mirrors `AuthModal`): paste a supermarket
  URL → the homepage analyse flow (routes to `/?url=…`, which the homepage reads on mount, runs, and
  strips), type anything else → community search (`/discover?q=…`). The `looksLikeUrl` heuristic moved
  to `lib/retailers.ts` so the hero box and overlay share one intent test. The nav now collapses on
  mobile (`hidden sm:flex`, per DESIGN.md), leaving the bar to wordmark + search + account. No new deps.
  Verified live: trigger present off-home/absent on home, intent chip + Analyse/Search label, text →
  `/discover?q=`, URL handoff → `/?url=` → analyse runs + param stripped, console clean, build green.
- **L1d-1 — V3 app shell (design port, slice 4a):** the header is now a **full-width, sticky, blurred
  bar** across every app page instead of a header hand-copied inside each 640px column. `SiteHeader`'s
  `left` variant renders `sticky top-0 w-full border-b bg-canvas/75 backdrop-blur-md` with an inner
  container width-matched to the page (`width="tool"` default, `"wide"` = 1140px on Discover), and is
  lifted out of `<main>` to sit as a sibling so it can go edge-to-edge; each page's outer wrapper became
  a `flex min-h-screen flex-col` with `main` as `flex-1` (footer stays anchored). New `HeaderNav` client
  island marks the **active section** via `usePathname()` (active = ink, inactive = muted) and folds in
  the old admin gate (`AdminNavLink` removed). Welcome keeps its centered, non-sticky onboarding header
  (deliberately outside the shell). The **header search overlay** is the next slice (L1d-2). No data
  changes, no new deps. Verified live: sticky `top:0`/`z-40`/`blur(12px)`/`canvas/75` full-bleed bar,
  per-page inner width (640/1140), active pill on `/discover`·`/lists`·`/feed`, content clears the bar,
  pinned after scroll, product AddToList + AccountMenu (dropdown above content) intact, L1c count
  unchanged, console clean, `build` green.
- **L1c — V3 analysis view (design port, slice 3):** the analysis screen Jitain singled out. The
  ingredient count is now the **hero of the screen** — a big Playfair `natural`-green number (58px) +
  "ingredients in this product" (Playfair 23px) + an "In label order — N natural, N processed"
  subline (counts computed in code, never the model). The `ReadStrip` line folds into this
  `CountLede` block; `count` comes from extract so the number is striking immediately, even mid-stream.
  Rows lose the `01` zero-pad for a plain Playfair `1, 2, 3`; the tap-expand becomes V3's **two-beat**
  labelled blocks — uppercase "What it is" / "In this product" rubrics over each text (each beat
  hides when its field is empty). Design canon gained a documented **Statement** type step (the one
  Playfair-number-as-statement exception to counts-in-Inter). Verified live on `/p/oatly-…`:
  count = Playfair 58px `rgb(46,125,82)`, plain row numbers, both beats render, Nutrition tab intact,
  console clean. The `role` microlabel was **kept** (documented F rule) — V3's row drops it; Jitain to
  confirm. L1d (sticky app shell + header search overlay) + per-screen passes still open.
- **L1b — V3 homepage (design port, slice 2):** rebuilt the homepage to the V3 layout. New
  `HomeSearch` is the locked dual-intent box — paste a URL → analyse (existing flow); type anything
  else → `/discover` search (keyword now, L3 semantic later) — with a live intent chip. V3 hero
  (eyebrow rule, Playfair h1 with the italic-green "your", lede), SiteHeader nav → pills, and a new
  `PopularLists` strip (`/api/popular`, saves-only, hides when no signal). `UrlForm` removed.
  Verified live: hero + intent detection (text→Search, URL→Product link) + Popular card renders with
  a real save + all pages 200 + clean console. Sticky full-width shell + count view are L1d/L1c.
- **L1a — the V3 world (design port, slice 1):** the whole app moved to V3 "warm boutique" via the
  token layer — cream `#F4EDE3` canvas, warm paper `#FDFAF6`, brown-black ink `#2D2417`, warm
  hairline `#E8DDD0`, **Playfair Display** display font, warm-tinted shadows. `lib/cover.ts` covers
  are now flat V3 tints (no gradients); OG route matched. Natural/Processed (green/amber) untouched —
  still the one meaningful colour. Design canon (`DESIGN.md` + `.impeccable/design.json`) updated to
  V3 so the design hook enforces the new system. `muted` darkened to `#766753` for WCAG AA on cream
  (measured 4.71:1). Verified live: bg/type/covers/tags/contrast + clean console. Layout restructures
  (hero, dual-intent search, count view) come in L1b/L1c.
- **L6 — Save-only (upvote removal):** the product/list Upvote is gone — Save is the one social
  signal. Votes API narrowed to comments (product/list → 400), the UpvotePill mounts removed from
  the list + product pages, "Popular this week" ranks by saves alone, and the feed no longer shows
  "upvoted" stories. Comment upvotes stay (they drive the thread's Top sort). Non-destructive — no
  migration, historical vote rows kept. Verified: API matrix (400/400/200-toggle), all pages, no
  console errors. *Remainder still open: product-favouriting + add-to-multiple-lists (needs schema).*
- **L5c — visibility auto-public:** a profile is private until it has ≥1 public list. `/u/[handle]`
  now `notFound()`s for non-owners of a 0-public-list profile, `generateMetadata` goes generic when
  private (no name/bio leak), and the owner gets a "publish a list to go public" nudge (Share hidden).
  Discovery surfaces were already compliant (search returns no profiles; suggested-curators inner-joins
  public lists). Verified: non-owner 404, owner nudge, public profiles unaffected.
- **L7 — region prioritisation:** Discover's "Recently added" grid soft-ranks by "% of a list's
  products purchasable in the viewer's region" — a retailer→region map (`lib/config.ts` +
  `lib/retailers.ts`), availability math (`lib/region.ts`), a batch composition query
  (`getListsRetailers`) + `withRegionAvailability`, a server-side "Shopping in US/UK" toggle, and a
  neutral availability line on `ListCard`. No migration (derived from `products`/`offers.retailer`);
  never a hard filter. Region math + the live query verified.
- **V3 design review (21 Jul):** 3 decisions logged (Upvote→Save, auth flow, share-card gradients) +
  L7 added as a build order. (`53633c4`)
- **Security S5 — response headers:** `next.config.mjs` now sends HSTS, X-Frame-Options DENY,
  nosniff, Referrer-Policy and Permissions-Policy (enforcing) plus a **report-only** CSP whose
  `connect-src` includes the Supabase origin. Verified: headers present, sign-in works through the
  CSP, zero violations. Two dashboard toggles left for M (leaked-password protection, Vercel WAF).
- **Security S1 — rate limiting:** `lib/ratelimit.ts` (sliding-window, Upstash, fail-open) on the
  paid routes — extract/analyze/nutrition-context by IP, explain/products-analyze by user — with a
  friendly 429. Inert until the Upstash REST vars are set. (`9eaf514`)
- **Security S2 — guest-publish wall:** `requireVerifiedUser()` — guests may analyse but every
  community write (lists/comments/follows/votes/saves/reports) needs a real account; client controls
  get a shared `useAuthGate()` that prompts sign-in/upgrade. Captcha deferred.
- **Docs:** rewrote the README for the current (Phase 3) product; added this changelog and
  `ARCHITECTURE.md` as the living technical reference.
- **Security plan (S-series):** audited shipped auth; recorded the hardening plan (rate limits,
  captcha + no-publish-for-guests, custom SMTP, account deletion). Not yet implemented — see
  `Baloo_Launch_Plan.md`. (`9eb4c97`)
- **Org pass:** archived 12 historical docs to `docs/archive/`, added CI (typecheck + build),
  allowlisted read-only MCP tools. (`58ad98a`, `0c2c837`)
- **Launch plan (beta):** V3 design direction chosen; save-only, search-as-homepage, seed-supply
  decisions locked. (`efeda08`)

## Phase 3 — Community platform (shipped)
- **P1–P2 — Product/Offer + analysis engine:** `offers` table, `analysis_status`, pg_trgm; a
  framework-agnostic pipeline (`lib/analysis/`), a resumable background analyse engine
  (`runAnalysisForProduct`), the identity short-circuit (known product → skip analysis, add an
  offer), offers RLS, and the `ANALYSIS_MAX_TOKENS` fix for silently-truncated long analyses.
- **G9 — Moderation:** reports, admin queue (`/admin`), soft-hide tombstones, self-delete,
  `requireAdmin`.
- **G8 — Comments + "Explain this":** threaded comments; an AI explanation card (`/api/explain`).
- **G7 — Signals:** saves + votes with a popularity ranking.
- **G6 — Follows + feed:** the social graph, `/feed`, and the `activity` event log.
- **G5 — Discovery + profiles:** `/discover`, public `/u/[handle]` profiles, cross-entity search.
- **G4 — Lists:** create/edit, public list pages, covers, OG share images, add-to-list.
- **G3 — Canonical catalog:** dedupe on `canonical_key`, product pages (`/p/[slug]`), shared
  ingredient cache, ingest into Postgres.
- **G2 — Accounts:** Supabase Auth (email/Google/guest), `requireUser`, `/welcome` handle setup.
- **G1 — Foundation:** Drizzle schema, lazy DB client (optional-infra), RLS policies, seed/check
  scripts.

## Phase 2 — Nutrition + richer analysis (shipped)
- **Order D — Homepage board:** live "recent scans / top retailers" board over Redis, load-time only.
- **Order F — Progressive ingredient list:** collapsed rows (rank, name, %, role, N/P) unfolding to
  the full explanation; neutral `role` + one-sentence `product_summary`.
- **B1–B4 — Nutrition:** verbatim panel extraction, UK reference intakes (presets), all maths in
  code (`lib/nutrition.ts`), a neutral nutrition tab with the always-on disclaimer — no scores.
- **Order C — Scan logging:** fire-and-forget `recordScan` (no PII) powering the board.
- **Order A — Richer descriptions:** rewritten nutritionist prompt.

## Phase 1 — The tool (shipped)
- URL → Firecrawl scrape → Claude extract → streamed per-ingredient analysis, with a 7-day Redis
  URL cache, optional Loops email capture, and the single friendly-error contract. Runs with no keys
  via the mock pipeline.
