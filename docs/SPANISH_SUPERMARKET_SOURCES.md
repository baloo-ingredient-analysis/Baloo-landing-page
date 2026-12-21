# Spanish supermarket data sources — field survey

> Re-investigation (Dec 2026) of how to get clean, quality product data from Spanish supermarkets to
> complement Open Food Facts. Each chain was probed directly (its own site/API), not taken from
> third-party claims. Companion to `MERCADONA_SOURCE_PLAN.md` and the `baloo-data-source-landscape`
> memory. **The legal posture (Order M0) for reusing retailer data in production is unresolved and gates
> shipping any of this — these are findings, not a green light.**

## What we actually need from a chain

Our ingredient *analysis* is produced independently (Claude), so from a supermarket we want: the
**EAN** (our `canonical_key` — without it a product can't dedup/merge onto OFF or another source), the
**raw ingredient text** (label order), the **nutrition panel**, and a **clean photo**. The EAN is the
one thing we can't synthesise, and it's the field most chains hide.

## Per-chain findings

| Chain | Access | EAN | Ingredients | Nutrition | Photos | Verdict |
|---|---|---|---|---|---|---|
| **Mercadona** | Open JSON API, no auth | ✅ | ✅ label order | ⚠️ rarely | ✅ 3600px | **Best fit — built.** Only chain giving EAN + ingredients openly. |
| **Alcampo** | Ocado API `/api/webproductpagews/` (reachable) | ❌ internal id | ✅ | ✅ **full panel** | ✅ 1280px | Rich, but no EAN → dedup problem. |
| **Bonpreu/Esclat** | Same Ocado API as Alcampo | ❌ internal id | ✅ | ✅ full panel | ✅ | Same as Alcampo (shared platform). |
| **Carrefour** | Akamai bot-protected; data API 403s to automation | ✅ (on page) | ✅ | ✅ | ✅ | Scrape-only, actively blocked. Not a clean path. |
| **Eroski** | Server-rendered HTML (no JSON API) | ❌ internal id | ✅ (in HTML) | ✅ | ✅ | Scrape-only, no EAN. |
| **DIA** | SPA, internal PLU ids | ❌ | ⚠️ weak | ⚠️ | ✅ | No EAN, thin ingredients. |
| **El Corte Inglés / Hipercor** | Embedded page JSON, no open API | ⚠️ sometimes | ✅ (on page) | ✅ | ✅ | Scrape-only. |
| **Consum** | Store gated behind login (`login_required`) | — | — | — | — | Not publicly accessible. |

Probed directly: Mercadona, Alcampo, Bonpreu, Carrefour, Eroski, Consum. Carrefour, ECI, DIA page-data
cross-checked against third-party scraper docs + OFF.

## The two clean patterns

1. **Mercadona (open, free, EAN).** Already built (`lib/mercadona.ts`). The only chain where a product
   lands with EAN + complete ingredients + a high-res photo from one unauthenticated call. Nutrition is
   the gap (pair with OFF by barcode).
2. **Ocado platform (Alcampo + Bonpreu), free, no EAN.** `GET /api/webproductpagews/v5/products/bop?retailerProductId=<id>`
   returns ingredients (in `bopData.fields`) **and a full numeric nutrition panel** — the thing Mercadona
   lacks — plus photos to 1280px. Blocker: products are keyed by an internal id, no EAN, so they can't
   dedup onto OFF/Mercadona by barcode. Usable only if we (a) accept the non-barcode `canonical_key`
   fallback (normalised brand+name, with duplicate risk), or (b) recover the EAN another way.

Everything else (Carrefour, Eroski, DIA, ECI, Consum) is bot-blocked, login-gated, or hides the EAN, so
none is worth a dedicated clean client.

## The "all chains at once" option: finditapp.es

A commercial aggregator exposes **one JSON API across 15 ES chains** (Mercadona, Carrefour, Alcampo,
Eroski, Consum, DIA, Aldi, El Corte Inglés, Caprabo, BM, Ahorramás and more) with an `eans` array,
`ingredients`, `nutrition`, `image`, and `precio`. It looked like the one-shot answer for the chains
that hide the EAN; a full desk evaluation (`FINDITAPP_EVALUATION.md`, 21 Dec 2026) says **SKIP**, on two
independent grounds:

1. **Legal: incompatible with our model.** The API terms (finditapp.es/api/terminos) **prohibit storing
   the data beyond a 72-hour cache** and prohibit redistributing/publishing the dataset. Baloo's whole
   architecture is a *permanent* EAN-deduped catalog with public `/p/[slug]` pages, which those clauses
   forbid. It also scrapes retailers with no licence ("no agreements with any supermarket"), so it cannot
   grant us reuse rights over the underlying label IP.
2. **The data wouldn't fill our gap anyway.** The `eans`/`ingredients` fields are populated only "cuando
   la cadena los publica" and evidence shows they are empty for the **own-brand** products of the
   EAN-hiding chains (DIA/Alcampo/Eroski) while present for national brands, which OFF already covers free.

Other corrections to the earlier homepage read: **Bonpreu/Esclat is NOT covered** at any price, and
`nutrition` is an undocumented nullable object (shape unconfirmed). Pricing is per chain, per month,
VAT excluded: 40€ for one, 30€/25€/20€ with volume; the 3 relevant EAN-hiding chains ≈ 1,089€/yr with
IVA. A live, non-persisted lookup with "Datos de Findit" attribution *is* permitted, but that is not how
Baloo uses data.

## Recommendation

- **Keep Mercadona as the free own-brand anchor** (EAN + ingredients + best photos). Done.
- **Add Alcampo/Bonpreu (Ocado) only after deciding the EAN question** — they are the cheapest way to add
  the nutrition panel Mercadona lacks, but they must not create duplicate catalog rows.
- **Don't build Carrefour / Eroski / DIA / ECI / Consum individually** — blocked, gated, or EAN-less.
- **finditapp.es: SKIP** (`FINDITAPP_EVALUATION.md`). Its licence forbids our permanent catalog (72h-cache
  cap + no redistribution) and its EAN/ingredient fields are empty for exactly the own-brand products we
  need. A free 14-day trial would only document *why* we skipped; it is not a path to adoption.
- **The EAN recovery problem is the real research task** for any no-EAN chain: options are a barcode
  source keyed the other way (we hold a Go-UPC contact) or matching to OFF by brand+name. Unsolved.
