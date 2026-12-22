# Mercadona / Hacendado as a data source — implementation plan

Status: **M1 + M3 BUILT, preview-only** (18 Dec 2026). The client/mapper (`lib/mercadona.ts`), importer
(`lib/mercadonaImport.ts`), backfill (`scripts/seed-mercadona.ts`, `npm run db:seed-mercadona`) and
fixture tests (`lib/mercadona.test.ts`, 6 passing) are in on branch `feat/seed-catalog-search`. Validated
live as a dry run: walked 152 categories, mapped Hacendado products with complete label-order ingredients,
**no catalog writes and no Claude calls**. Running `--run` against the live catalog is still gated on the
Order M0 legal decision. Re-verified live: the EAN endpoint now 404s (fetch by product id instead), and
ingredients live under `nutrition_information.ingredients` (HTML), not `details.ingredients`. Still TODO
before production: a `mercadona` provenance source (enum + `ingestAnalysis` param, needs a migration), and
the nutrition pairing (M4). Grew out of investigating nutriinfo.es, grocery-cli, SUPERMARKET-API,
RadarSuper, and Mercadona's own public API; raw findings in the `baloo-data-source-landscape` memory.

## Why

Open Food Facts is the catalog's source today, and it is inconsistent for Mercadona's own brand
(Hacendado): low-resolution or shelf/cropped photos, uneven ingredient and nutrition coverage. Hacendado
is a large share of the Spanish basket, so cleaning it up matters for a Spain-first beta.

Mercadona's open API (`https://tienda.mercadona.es/api/products/{id}/`, the same one grocery-cli wraps)
gives, for every Hacendado product (verified live across 15 categories):

- `brand` = "Hacendado" (clean, separate field)
- `ean` (barcode) on every product, plus `GET /api/products/ean/{ean}` — this lines up with our
  `canonical_key` (barcode), so Mercadona data **merges onto** existing OFF rows, it does not replace them
- label-order ingredient text (HTML), present on ~14/15 products
- official studio photos at **3600×3600** on every product
- rich metadata (origin, legal name, storage, supplier)
- gap: the **numeric nutrition panel is mostly absent** (~1/15); Mercadona likely renders it from the pack image

Proven in a same-product A/B (Hacendado white wine vinegar, same EAN, same `compositeHero`, only the source
photo differs): at the label, OFF's 400px collapses into an unreadable smear while Mercadona's 1500px stays
fully legible (nutrition panel, barcode, text). See `docs/SHARE_CARDS.md`.

## Sources evaluated — build vs reuse

Every source surfaced in the research, and the role each one plays here:

| Source | What it is | Coverage | Role |
|---|---|---|---|
| **Mercadona public API** | the retailer's own open REST API (`tienda.mercadona.es`) | ES Mercadona/Hacendado | the raw upstream: brand, EAN, label-order ingredient text, 3600px photos. The free self-built path (M1/M3). |
| **nutriinfo.es** | managed structured DB built on Mercadona's API, bearer-auth REST | ES Mercadona/Hacendado | the paid managed path. Adds the nutrition panel + NOVA + clearer data ownership. Path B / M4, or the whole source on its own. |
| **SUPERMARKET-API** (DavidTorro) | self-host FastAPI, Apache-2.0 | ES Mercadona/Consum/Masymas/Lidl | ready-made EAN + photo fetcher we could fork/self-host instead of writing M1 by hand. No ingredients/nutrition. |
| **grocery-cli** (jgalea) | Go CLI + MCP, MIT | ES + PT + UK + more | its Mercadona adapter drops ingredients/photos, so not for Hacendado. It is the UK track (M6, Tesco/Sainsbury's). |
| **mercaapi** (m0wer) | self-host Mercadona wrapper, MIT | ES Mercadona | evaluated and set aside: nutrition is AI-estimated (breaks our never-invent rule), ingredients/EAN unclear. |
| **RadarSuper** | ES price comparator with ingredients/nutrition/EAN | ES, 5 chains | no API or export (RSS news only), so not an integration — partnership or reference only. |

Two credible integration paths fall out of this:

- **Path A — self-built, free.** Our own thin Mercadona client (or a fork of SUPERMARKET-API) plus
  ingestion. Full control, no fee, but we own the scraping, the nutrition gap, and the legal risk.
- **Path B — managed, paid.** Consume nutriinfo.es. It already has the structured data including the
  nutrition panel we would otherwise be missing, with clearer terms than scraping Mercadona ourselves.
  Costs €9.90–79.90/mo, API-only on the paid tiers, and the ingredient label-order needs confirming.

The build orders below describe Path A, with nutriinfo (Path B) plugging in at M4. Path B can also stand on
its own as the entire data source if the M0 legal decision favours paying for cleaner terms over scraping.
grocery-cli, mercaapi, SUPERMARKET-API and RadarSuper keep the roles in the table above.

## The two uses (keep them separate — different value and risk)

1. **Hero photos** for the share-card compositor. Lowest risk, highest visible value, already proven.
2. **Catalog ingestion** (brand + label-order ingredients + identity). Higher value, touches more, and
   depends on the ingredient text plus the nutrition gap.

## Blocker to settle first

**Order M0 — Legal posture (human decision, blocks production).** Mercadona's API is unofficial and
undocumented, and reusing a retailer's product data and photos in a commercial product is a grey area.
Options: (a) accept the risk for the beta with clear attribution; (b) use nutriinfo.es under its published
terms instead (paid API, clearer ownership of the structured data, and it fills the nutrition gap); (c) a
partnership/permission conversation. No Mercadona-sourced data reaches production until this is answered.
Everything below can be built and validated on preview without shipping.

## Build orders

**Order M1 — Mercadona client (read-only, no DB changes).** `lib/mercadona/client.ts`: a thin,
framework-agnostic wrapper over the open API (product by id, product by EAN, category walk; Algolia search
optional). Per-warehouse + language config, request timeouts, and the optional-infra pattern (every call
degrades to null/[] on failure, never throws), matching `lib/openfoodfacts.ts`. Unit-tested against saved
JSON fixtures so tests need no network. Nothing else depends on it yet.
- **Reuse option:** DavidTorro's **SUPERMARKET-API** (Apache-2.0, FastAPI) already does exactly this fetch
  (EAN + photo + category walk) for Mercadona/Consum/Masymas/Lidl. Forking or self-hosting it could stand
  in for the hand-written client on the identity/photo fields, which is most of M2. It has no
  ingredients/nutrition, so M3 still needs the raw Mercadona API (for the ingredient text) or nutriinfo.
  Trade-off: an extra deployed service vs ~150 lines of client in our own `lib/`.

**Order M2 — Hero photos (the quick win).** For a Hacendado product we already hold (matched by EAN),
use the Mercadona high-res packshot as the compositor's source instead of OFF's image. This delivers the
hero-quality fix without touching catalog identity, ingredients, or nutrition.
- Storage: add `products.packshot_url` (a dedicated high-res hero source) rather than overwriting
  `image_url`, so the product page and lists keep their existing display image and only the hero generator
  prefers the packshot.
- Wiring: in `lib/sharecard/generate.ts` / `scripts/generate-heroes.ts`, prefer `packshot_url` when set.
  The existing quality gate (`packshotQuality.ts`) and `compositeHero` are unchanged.
- Cutout cost: Mercadona photos exceed remove.bg's free 0.25MP tier, so remove.bg would cost ~1 credit
  each. Options, cheapest first: downscale to ~0.25MP before remove.bg (keeps it free, loses some
  sharpness), use Higgsfield's `image_background_remover` (a true matting cutout, paid from Higgsfield
  credits we already hold), or buy remove.bg credits. Recommend deciding this per batch size.

**Order M3 — Catalog ingestion.** `lib/mercadonaImport.ts`, mirroring `lib/offImport.ts`
(`importOffMapped`): map a Mercadona product → clean the HTML ingredient text → `analyseIngredients`
(our existing Claude engine, "Claude is the extraction layer") → `ingestAnalysis` with `canonical_key` =
EAN. Because dedup is on barcode, a Mercadona import converges with any existing OFF row for the same
product (one row per real product), upgrading its brand, ingredient order, and photo. A backfill script
(`db:import-mercadona`) paginates Mercadona categories, rate-limited and idempotent (a known, analysed
barcode is reused, never re-analysed, same short-circuit as OFF).

**Order M4 — Nutrition gap.** Mercadona's API rarely carries the numeric panel. Options: (a) keep OFF's
nutrition where it exists (the barcode merge already gives us best-of-both); (b) add nutriinfo.es (paid
API) for structured declared/estimated nutrition, which fits our "verbatim, never invented" rule via its
`origen` flag; (c) leave it sparse — the Nutrition tab already degrades gracefully. Recommend (a) to start,
(b) if nutrition coverage proves important for the beta.

**Order M5 — Offers + freshness (optional).** Mercadona gives price and store context, so an import can
record an "available at Mercadona" offer (the P1 Product/Offer split) and refresh stale products on a
schedule. Defer until M2/M3 land.

**Order M6 — UK later (grocery-cli).** Separate track. grocery-cli reaches UK chains (Tesco, Sainsbury's,
Morrisons) where direct scraping is blocked, but its Mercadona adapter is thin and all of it is unofficial.
Revisit for UK expansion, not for the Spain beta.

## How to validate before committing

Reuse the `/compare` harness (the `feat/off-compare` branch, already built to A/B OFF against a commercial
DB) to show Mercadona vs OFF side by side on real barcodes before any catalog write. For heroes, the A/B
already done (vinegar, olive oil) is the evidence; extend it to a handful of products if more is wanted.

## Risks (carry through every order)

- Legal reuse of retailer data/photos (Order M0) is the real gate.
- Unofficial, undocumented, per-warehouse endpoint that can change without notice.
- Ingredient text is HTML and needs light cleaning before the engine.
- remove.bg cost on full-size photos (Order M2).
- Mercadona covers Spain only, and only products it sells (it does not carry Oreo, for example).

## Recommended sequence

Settle **M0** first, because it also decides Path A vs Path B:

- If M0 favours scraping (free, more control): **Path A** — M1 (client, or fork SUPERMARKET-API) → **M2
  (hero photos)** for immediate proven value → M3 (catalog) → M4 (add nutriinfo only if nutrition matters).
- If M0 favours cleaner terms over scraping: **Path B** — consume **nutriinfo.es** as the source. It
  covers identity, ingredients, photos and the nutrition panel in one paid API, so it collapses M1/M3/M4
  into one integration, at a monthly fee and with the ingredient label-order to confirm.

Either way, **M2 (hero photos) is the quick win to ship first** once a source is chosen: the quality win is
proven and it touches nothing in catalog identity. M5 (offers/freshness) and M6 (UK via grocery-cli) are
later tracks regardless of path.
