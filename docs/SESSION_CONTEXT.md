# Session context — start here (cross-session continuity)

> Each Claude/agent session starts blank. It only knows what's in this repo, what the user pastes, or
> (when available) Notion memory. The Notion workspace is on the free plan and has hit its block limit,
> so Notion memory can't be written yet — **this file is the durable memory in the meantime.**
>
> **End-of-session rule (standing instruction from Miquel):** before wrapping up any session, update this
> file to reflect new state and decisions, and update `docs/CHANGELOG.md` + any other doc a change
> touched. This is part of "done". If Notion memory becomes writable later (workspace upgraded), mirror
> this context there too (see `notion://docs/memory`).

## Current state (30 Dec 2026) — read this first
- **Merged 30 Dec:** PR 53 (search is text only, no link pasting; the website is not the mobile version, Igor builds the app)
  and PR 54 (no nutrition block when the engine sends none).
- **BUG-001 and BUG-002 fixed in `fix/ingredient-safety`** (approved 30 Dec). Code only: stored products still need repair, and
  Miquel must see that list and approve it before any production change.
- **Shared catalogue sync built, switched off** (`feat/engine-catalog-sync`). To turn it on: apply migration `0021`,
  set `CRON_SECRET` and `ENGINE_SYNC=1` on Vercel. Migration and flags need Miquel's explicit OK.
- **Mercadona data is on hold (Jitain, 24 Dec).** Their `robots.txt` disallows `/api`: no new requests and no new
  Mercadona submissions until it is decided. 8 test products are in the shared catalogue, 30 are live on the web.
  Meanwhile, test with sources we are entitled to use and finish the web integration.
- **Project review done on `chore/project-review`** (security, bugs, speed, dependencies, ideas). Read
  `docs/PROJECT_REVIEW_2026-12.md`. Migration `0020`, which closes a critical access hole, was
  applied to the live database on 23 Dec 2026.
- **Working copy moved out of OneDrive** to `C:\Users\pite2\proyectos\baloo-web` (OneDrive offloaded
  `node_modules` and crashed lint). Do not work from the old OneDrive copy.
- **Catalog seeding + Mercadona is merged and deployed** (PR #47, squash `322c362`).
- **PR #43 (Instagram desktop) is redundant:** its change reached `main` inside PR #45. Retested on
  production 22 Dec: the desktop button saves the card and opens Instagram. The PR can be closed.
- **On hold:** seeding from the OFF dump waits for Jitain (OK on spend and product count).
- **Two live search problems found and fixed in code 22 Dec** (same PR as this note):
  1. **OFF renamed its search fields.** search.openfoodfacts.org rejects `brands_tags` and
     `countries_tags` with HTTP 400; it now uses `brands` and `countries`, with values such as
     `xx:casa-tarradellas` and `en:spain`. Brand search and the ES/UK filter had been failing silently.
     Fixed in `lib/openfoodfacts.ts` (`brandClause`, `cleanOffBrand`), and rejected queries are now logged.
     The barcode API still uses the old names (checked 22 Dec), so `mapOffProduct` must stay as it is.
  2. **Every production search took about 14s** because Upstash had deleted the free Redis database (it does
     so after 14 days without activity). Miquel created a new one on 22 Dec; verified live: 30 searches pass,
     then HTTP 429. `lib/redis.ts` is the one shared client and gives up quickly if this happens again, but
     caching and rate limits stay off until the database is recreated and Vercel is redeployed.
- **Domain:** which one to use is undecided, so do not point the app at any domain or raise it as a next
  step until Miquel says it is chosen. Email setup waits for that too. (`baloo.life` expired 15 Dec 2026.)
- **Production URL:** `baloo-web-git-main-pitelet.vercel.app`. `baloo-web.vercel.app` is someone else's site.

## Where things live (so nothing gets re-derived)
- **Code:** this repo, `baloo-ingredient-analysis/Baloo-landing-page`. Deep reference in `docs/`
  (ARCHITECTURE, CHANGELOG, SHARE_CARDS), root `CLAUDE.md`, `PRODUCT.md`, `DESIGN.md`,
  `Baloo_Launch_Plan.md`, `docs/PRE_LAUNCH.md`.
- **Web Supabase project:** `pppwlwelzhyizlphxcfp`. **Engine (Igor's) Supabase:** `rahjnurtpwygtaayzfgi`.
- **Notion:** `Baloo_Project_Hub` is the working board. The **17-screen web inventory** is the
  "Screen by screen" doc (shared as a PDF, 13 Oct 2026) — the current web app, the starting point for
  the redesign. The **mobile app is still to design**. (This doc is NOT in the repo; it lives in Notion /
  as a shared PDF — ask Miquel for it rather than trying to recreate it.)
- **Designer Kat** starts ~late Oct 2026 and owns visual design/UX (web + the mobile app screens).

## The 17 web screens (from the "Screen by screen" doc, 13 Oct 2026)
Home/tool · Search results · Product page · Ingredient expanded · Nutrition · Discover · List page ·
Profile · Feed/Following · Comments/discussion · Pantry · New list · List editor · Lists empty ·
Sign-in · Settings · Moderation. Mobile app screens: still to design.

## Already built — don't rebuild (check here first)
- **Language / i18n shell is DONE** (Jitain's "UI shell for languages" big win). `lib/i18n/` has it all:
  `config.ts` (locales `en`/`es`, `localizePath`/`stripLocale`, gated behind `NEXT_PUBLIC_I18N_ENABLED`),
  `server.ts` (`getLocale` via the `x-locale` header), `context.tsx`
  (`LocaleProvider`/`useT`/`useLocale`), a 221-line typed `dictionaries.ts` (`es` is `typeof en`, with
  **real Spanish**), `metadata.ts`, `useLocalizedRouter.ts`, plus `middleware.ts` (routes `/es` →
  `x-locale`, strips the prefix) and `components/LocaleToggle.tsx` / `components/i18n/LocalizedLink.tsx`.
  ~20 surfaces are wired. It's OFF until the engine serves Spanish content. Remaining work is only
  *extending dictionary coverage* to the not-yet-wired screens (product/list pages, settings, editor,
  moderation, profile) — speculative while the flag is off, so not urgent.
- **AI-bot text (llms.txt) is DONE** (see below). **Share cards** — see the share-cards section.

## Guardrail that never moves
- **Score-free, forever.** No score, rating, traffic-light, or good/bad verdict anywhere. The
  Natural/Processed pill is the only meaningful colour.
- **Full ingredient list, always.** Never surface or let a product be added without a complete
  ingredient list — the per-ingredient breakdown is the whole point. Fix an empty search by seeding
  WIDER, never by loosening the gate.

## Catalog seeding + Mercadona source (19 Dec 2026, merged 22 Dec in PR #47)
Search tested badly on a call ("pesto" → ~2 results, no ingredients) because the catalog was nearly
empty and cold queries fell back to live OFF. Two parts, both keep the full-ingredient gate intact:
- **Search polish (Part 1):** OFF result cards now show an ingredient preview line + a "From Open Food
  Facts · tap to add" label, the live OFF call is cached (`lib/cache.ts` `cacheGetJson/SetJson`,
  `searchOffCandidatesResult`), and "OFF unreachable" is distinguished from "no results" in
  `/api/search` + the UIs. Files: `lib/openfoodfacts.ts`, `lib/cache.ts`, `app/api/search/route.ts`,
  `components/discover/SearchBox.tsx`, `components/lists/ListEditor.tsx`, `lib/i18n/dictionaries.ts`.
- **Seed wider (Part 2):** `scripts/seed-off.ts` expanded 18 → 149 curated ES/UK products. Real run:
  **imported 45, reused 17, not found 87** (~42% OFF yield — OFF genuinely lacks complete lists for
  most ES own-brands, which is the gap Mercadona fills).
- **Mercadona (Hacendado) source — BUILT + live:** `lib/mercadona.ts` (client+mapper),
  `lib/mercadonaImport.ts`, `scripts/seed-mercadona.ts` (`npm run db:seed-mercadona`),
  `lib/mercadona.test.ts` (6 passing). **30 Hacendado products imported into the LIVE catalog** (Miquel
  said "risk it" on the M0 legal call, 18 Dec). Verified: 3 product pages render the full breakdown
  (ES→EN, label order, two-axis tags, "what it is"), search "vinagre" returns 11 from our catalog. All
  tagged `source = 'mercadona'` → removable with `delete from products where source = 'mercadona'`.
  Batch skewed to oils/vinegars/salts (category-walk order); mayo/sauces/dairy need a higher `--limit`.
- **New provenance field:** `source?` threaded through `IngestInput`/`ingestAnalysis`; `ProductSource`
  gained `'mercadona'` (text column, no migration). OFF imports are tagged
  `open_food_facts` since 22 Dec; older OFF rows still say `user_scan`.
- **Other ES chains surveyed (own API + own data?):** Mercadona is the only major chain exposing **EAN +
  complete ingredients openly**. **Alcampo** (Ocado, `/api/webproductpagews`) returns ingredients AND a
  full nutrition panel but NO EAN (internal id → dedup problem). **Carrefour** has ingredients+nutrition+EAN
  but only via scraping its SPA. Eroski/DIA/ECI = scrape-only, mostly hide EAN. Aggregator shortcut:
  finditapp.es (15 chains, paid). Details in `[[baloo-data-source-landscape]]`. **Alcampo/Bonpreu (Ocado)
  DROPPED (22 Dec):** no EAN AND the API is WAF-blocked to server-side requests (403; serves a browser
  session only), and both are own-brand chains that don't carry Hacendado — so Ocado could never fill the
  Hacendado nutrition gap anyway.
- **Nutrition backfill — BUILT + RUN (22 Dec):** `scripts/enrich-off-nutrition.ts`
  (`npm run db:enrich-off-nutrition --run`; flags take NO `-- ` and use `=`, e.g. `--limit=50`). For any
  barcoded catalog row with no nutrition panel, re-fetch OFF by barcode and write its nutriments if present.
  Never overwrites an existing panel (`insertNutritionIfMissing`, onConflictDoNothing). No Claude spend —
  values copied verbatim (rule B1). New query `getProductsMissingNutrition`. **Ran on the live catalog: 36
  missing-panel rows scanned → 8 panels written** (mostly Hacendado salts/oils/vinegars); 7 OFF has no panel,
  21 not in OFF. OFF is thin on Hacendado nutrition — the gap Ocado would have filled if it were accessible;
  it stays open for ~21 Hacendado rows. Re-run-safe + free, so re-run later to catch OFF additions.
- **npm flag footgun (fixed 22 Dec):** `npm run <script> -- --flag` silently dropped the flags on PowerShell
  (an `--run` became a no-op DRY RUN). The 3 new scripts (`off-dump-extract`, `seed-off-dump`,
  `enrich-off-nutrition`) now ALSO read npm's `npm_config_*`, so the working form is `npm run <script> --run
  --limit=50` (no `-- `, values with `=`); direct `npx tsx scripts/<script>.ts --run --limit 50` works too.
- **OFF data-dump seeding path — BUILT (21 Dec 2026), not yet run at scale.** The name-by-name seed only
  resolved ~42% and hits the OFF API once per product; OFF asks heavy users to take the nightly dump
  instead. Two free, offline steps that reuse the existing gated import unchanged:
  `scripts/off-dump-extract.ts` (`npm run db:off-dump-extract --dump=<file>`) streams the gzipped
  JSONL dump, keeps only ES/UK + complete-ingredients + EAN + usable-name rows, and writes mapped
  candidates to `data/off-candidates.jsonl` (git-ignored) — no DB, no Claude, no API; then
  `scripts/seed-off-dump.ts` (`npm run db:seed-off-dump --run --limit=N`) runs `importOffMapped`
  (analyse + ingest, barcode-keyed) over the candidates, dry-run default, paced, re-run-safe. Only spend
  is Claude analysis (~$0.04/new product, ~$40/1,000). The name-gate (`isUsableOffName`, shared with live
  search) and the full-ingredient guardrail are intact. Dump images live in a nested `images` object (no
  `image_front_url`), so the extract reconstructs the 400px front packshot URL from `front_<lang>.<rev>`.
  **Next:** download the dump once, extract, then seed in a ~20-product batch to confirm the per-product
  Claude cost before running thousands. ODbL (share-alike) — legal sign-off before any B2B/paid use.

## Share cards — current state (28 Oct 2026, branch `fix/bgremove-removebg`)
- **Built:** packshot ingestion (`products.image_url`); a Claude-vision **packshot quality detector**
  (`lib/sharecard/packshotQuality.ts`: `studio_3d/flat_scan/lifestyle/unusable` + pure `planHero`
  ladder); the image ladder **author cover (`lists.cover_url`) → real clean packshot → designed no-photo
  card → brand**; cards `editorialCard` (4:5 photo), `designedCard` (4:5 no-photo list), `wideCard`
  (1.91:1 unfurl), `productCard` (4:5, ingredient-first with N/P pill, photo-free).
- **Formats done — lists:** feed 4:5, story 9:16 (`?format=story`), unfurl 1.91:1. **Product:** 4:5 done.
- **Accuracy rule (Jitain, non-negotiable):** never AI-invented packaging. The hybrid composites the
  REAL Open Food Facts cutout onto a *generated backdrop* — not generative packaging. The generative
  hero path (Higgsfield marketing_studio) is still live and is the only thing that can produce a *wrong*
  card; recommendation on the table is to keep it OFF for launch and rely on real-photo + designed cards.
- **Hybrid compositor — AUTOMATED + VERIFIED END-TO-END (28 Oct 2026).** `lib/sharecard/composite.ts`
  (sharp: scale + place + contact shadows, layouts for 1–4) + `bgRemove.ts` (**remove.bg** background
  removal, cutouts cached in Supabase) + shipped backdrop `lib/sharecard/backdrops/cream-marble.jpg`. The
  PRIMARY hero renderer in `generate.ts` (`renderWithCompositor`); generative off unless `HERO_GENERATIVE=1`.
  Detector widened so clean **flat** fronts also composite (Jitain's call) — **later narrowed, see the 2 Nov
  quality pass below**. Ran the full pipeline live:
  real Coca-Cola Energy cutout → cream-marble backdrop → stored at `lists.hero_url` (list
  "kids-favourites-decoded"). remove.bg returns a clean cutout in ~8s and is **free** for OFF packshots
  (≤0.25MP → 0 credits). (Higgsfield has no plain bg-removal REST endpoint — its REST is generative — so
  `bgRemove.ts` calls **remove.bg**.)
  - **Four `db:heroes` script-path bugs fixed** (they only bite outside the Next.js runtime): backdrop now
    read from disk on a `file:` URL (Node `fetch` can't read `file:`); `lib/db/index.ts` forces `ssl:
    'require'` for Supabase (local `DATABASE_URL` loses `?sslmode=require` on every password reset);
    timeouts on remove.bg (60s) + vision grading (30s); `scripts/generate-heroes.ts` calls
    `process.exit(0)` (postgres.js pool otherwise keeps a finished run alive, looking like a hang).
  - **⚠️ Supabase key rotation gotcha (local only):** the project's keys were rotated via the Vercel
    integration — legacy anon/`service_role` JWTs are **disabled**. A stale `eyJ…` service_role key in
    `.env.local` fails Storage uploads with `signature verification failed` even though it *looks* valid.
    Use the new **`sb_secret_…`** key (dashboard → Settings → API Keys) as `SUPABASE_SERVICE_ROLE_KEY`;
    the public key is now `sb_publishable_…`. Vercel/prod already has the rotated keys. See `SHARE_CARDS.md`.
- **Quality pass (2 Nov 2026) — compositor is a BONUS, designed card is the DEFAULT.** A real OFF photo
  (an Oreo) composited poorly (low-res, cropped, shot on a shelf) and read as cheap on the marble. The
  compositor's ceiling is the OFF photo, and much of the catalogue is weak, so: **(1) full-res source** —
  `fullResOffImageUrl()` pulls OFF's `…full.jpg` instead of the `…400.jpg` thumbnail before bg-removal;
  **(2) stricter gate** — `usableForHybrid` now requires `studio_3d` AND confidence ≥ 0.75 (was any clean
  3D/flat at ≥0.5); the classifier prompt rejects cropped/cluttered/low-res shots → they fall to the
  designed card (reverses the "flat fronts too" widening — flag with Jitain); **(3) resolution floor** —
  `compositeHero` drops cutouts < 500px; **(4) `db:heroes --ids a,b,c`** to re-render specific products.
  - **⚠️ REAL BUG FOUND + FIXED — card fonts never loaded in the Node runtime.** `cardFonts.ts` (and
    `loadBackdrop`) used `fetch(new URL('./asset', import.meta.url))`, which throws in Node (a relative
    `/_next/static/media/…` path in the Next server). So **every list card was silently falling back to the
    flat `igCard`** — the editorial AND designed cards were not rendering in the running app. Both loaders
    now read from disk. **CONFIRMED in prod (2 Nov 2026):** `main` returns **HTTP 500** on `/api/share/
    list/[slug]` (both the editorial and designed paths) — every list share card was broken, not just
    degraded. The branch's preview returns **200 image/png** and renders correctly. No
    `outputFileTracingIncludes` needed: the fonts/backdrop load fine from the serverless bundle via the cwd
    read. Merging this fixes all list share cards in production.
- **Video/reel share — EXPERIMENT DONE (27 Oct 2026), it works & is shareable.** Winning approach:
  render the 9:16 card → **first-frame image-to-video** (Higgsfield `grok_video_v15_lite`, role
  `start_image`). The card is literally frame 1 so text/labels stay crisp; the model only adds subtle
  premium motion (slow push-in, drifting light). ~20 credits / 5s at 1080p. (seedance treated the image
  as a *reference* and regenerated → text risk; avoid for this.) Not yet wired into code — it's a
  validated manual flow.
- **Other pending:** profile share card + product unfurl still flat; category illustrations for the
  designed card (Kat); OFF image attribution column. (Many list heroes will be 1–2 products, not 4 — the
  quality detector drops messy OFF packshots, so richer packshots are the lever for fuller scenes.)

## Live launch blocker
- **No domain points at the app, and the choice of domain is open** (see "Current state"). SEO and llms.txt / AI-bot text have no effect until a domain is
  connected. The rest of the remaining launch work is ops/decisions in `docs/PRE_LAUNCH.md` (owners M =
  Miquel, J = Jitain); the code side (beta features + S-series hardening) is code-complete.

## People
- **Miquel** — owns the web (solo; newer to some infra, learning). Writes in Spanish; wants SHORT,
  humanized replies (summarize hard, no walls of text); group-chat drafts in first person. Develop on the
  designated feature branch, commit + push when done (attribution footer required), don't rebuild what
  exists (check repo + Notion first), confirm before outward/irreversible actions and before spending
  (e.g. Higgsfield credits). Values honesty about limits over false confidence.
- **Jitain** — co-founder / product lead. Cares most about **accuracy** (never a wrong or AI-invented
  product image — core to trust); set the share-card mockup direction; champions score-free. Owns
  product/brand decisions: voice/tone, core message, community-at-launch, naming (app vs web), legal.
- **Igor** — owns the recognition engine ("PureScan") on a separate Supabase, connected via the versioned
  `/api/v1` HTTP API (decision: do NOT merge the two backends). Engine returns name/brand/category/size +
  the two axes, score-free; it does **not** expose a product image URL. Cautious about AI risk; wrote the
  Oct 2026 competitor analysis. Engine presentation lags the web — don't flip `ENGINE_FIRST=1` in prod
  until he polishes.
  **23 Dec 2026:** Jitain decided analysis goes through the engine first (PR #42, still switched off). Re-test
  that day: some wrong texts (salt explained as the sal tree), several explanations over 38s, no nutrition
  for the gap products.

## AI-bot text (one of Jitain's "big wins") — already done in code
`app/llms.txt`, `app/list/[slug]/llms.txt`, `app/p/[slug]/llms.txt` + JSON-LD (`lib/seo.ts`) + AEO
(`lib/listMeta.ts`) cover the home/list/product bot-text spec. Inert live only because of the domain
blocker above.
