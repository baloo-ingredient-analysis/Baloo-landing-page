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

A commercial aggregator exposes **one JSON API across ~12 ES chains** (Mercadona, Carrefour, Alcampo,
Eroski, Consum, DIA, Lidl, Aldi, Hipercor, Ahorramas, MasyMas, Bonpreu) with **`ean`, `ingredientes`,
`nutricionales`, `image`, and `precio`** — i.e. it already solves the EAN + ingredients problem for the
chains that hide them. Pricing is **per chain, ~40€/mo for one, scaling down with volume (30€ for two,
25€ each for 3–9, 20€ beyond)**, with a 14-day free trial. Trade-offs: an unofficial scraper (same legal
grey area), an external dependency + recurring cost, and coverage "when the chain publishes" (unverified
per chain). It is the fastest route to clean data from *all* chains, if the budget and legal call allow.

## Recommendation

- **Keep Mercadona as the free own-brand anchor** (EAN + ingredients + best photos). Done.
- **Add Alcampo/Bonpreu (Ocado) only after deciding the EAN question** — they are the cheapest way to add
  the nutrition panel Mercadona lacks, but they must not create duplicate catalog rows.
- **Don't build Carrefour / Eroski / DIA / ECI / Consum individually** — blocked, gated, or EAN-less.
- **Evaluate finditapp.es on its 14-day trial** before committing to per-chain scraping: verify its EAN +
  ingredient coverage on ~20 real products, confirm commercial-reuse terms, and price it against how many
  chains we actually need. It may be cheaper and cleaner than maintaining several scrapers.
- **The EAN recovery problem is the real research task** for any no-EAN chain: options are a barcode
  source keyed the other way (we hold a Go-UPC contact) or matching to OFF by brand+name. Unsolved.
