# finditapp.es — evaluation for Baloo

> Desk evaluation (21 Dec 2026), multi-agent: 4 investigators (API schema, coverage, pricing+legal,
> fit) → 2 adversarial verifiers (does it return EAN+ingredients; can we reuse it legally; economics)
> → synthesis. No live API call was made (no key; signup is the team's to do). Sources at the foot.
> Companion to `SPANISH_SUPERMARKET_SOURCES.md`.

## 1. Verdict

**SKIP.** finditapp's licence forbids the one thing Baloo does with data (persist it permanently in an EAN-keyed catalog), and the single capability Baloo would pay for (a real EAN for own-brand products of EAN-hiding chains) is almost certainly empty exactly where we need it. Everything it reliably returns, we already get free. Only run the 14-day trial if the team wants to settle the one open question at zero cost (see Section 7); do not sign a paid plan.

## 2. What it is and what it returns

finditapp ("Findit", by Kodify Technologies SL, Alicante, operating since 2022) is a consumer grocery **price comparator** with a paid B2B REST API bolted on. It is price-first; label data is a secondary, conditional field. Source of truth for the schema is the live OpenAPI spec at https://api.finditapp.es/v2/openapi.json (v2.0.0), not the JS-rendered docs page.

- **Chains (high confidence):** 15 Spanish chains including Mercadona, Carrefour, Alcampo, Consum, DIA, Eroski, Aldi, El Corte Inglés, Caprabo, BM, Ahorramás. Covers 3 of the 4 EAN-hiding chains we named (Alcampo, Eroski, DIA). **Does NOT cover Bonpreu/Esclat at all** (confirmed absent from the list on https://finditapp.es/api). ~150,000 products, daily price refresh, price history since 2023.
- **EAN (high confidence it exists as a field; low confidence it's populated where we need it):** `ProductDetail.eans` is an array of strings, plus a `GET /v2/products/ean/{ean}` lookup. BUT the field is present only "cuando la cadena los publica." The coverage investigator inspected finditapp's own server-rendered product data and found **empty EAN and no ingredients** for three own-brand items (DIA "Al Punto" canelones /product/164174, "Alcampo Collection" galletas /product/283570, Eroski empanada /product/7521746), while a national-brand control (Coca-Cola /product/21797) carried a real EAN-13 and full ingredients in the same structure. **Caveat:** the adversarial verifier could not reproduce this via plain fetch (pages are JS-rendered) and no one could call the paid API without a key, so the own-brand-empty-EAN finding is well-supported inference, not a live-API confirmation.
- **Ingredients (high confidence, weak):** a single **nullable Spanish string**. The schema gives **no verbatim and no label-order guarantee** and has no ordering field. Baloo's hard rule is complete, label-order ingredient text, so this field cannot be trusted to satisfy it without per-product verification.
- **Nutrition (high confidence, undocumented):** `nutrition` is a nullable object with **zero inner properties defined** in the spec. We cannot confirm it returns structured per-100g values or which keys. NOVA and additives are absent entirely.
- **Images (medium, weak):** one nullable `image` URL, no resolution metadata. No reason to assume it matches Mercadona's own-API 3600px Hacendado photos; likely storefront-grade.
- **Freshness:** prices nightly; history from 2023. (Freshness is a price property, not a label property.)

## 3. Pricing and the free trial

- Per chain, per month, **VAT excluded** (https://finditapp.es/api): 1 chain = 40 EUR; 2 = 30 each; 3–9 = 25 each; 10+ = 20 each; all 15 = 300.
- The 3 covered EAN-hiding chains (Alcampo + Eroski + DIA) = **75 EUR/mo ex-VAT, ~90.75 EUR/mo with 21% IVA, ~1,089 EUR/yr.** Paying for Mercadona here would be pure waste (we already have its free API).
- **Trial:** 14 days, 2 chains of choice, 2,000 requests total, no history, no fuel, "no para un uso continuado." No self-serve signup; keys are emailed in 1–2 business days after a form request. Whether a card is required is not stated.
- Exact per-tier numeric quotas are **not published** (only the 2,000 trial cap); over-limit returns HTTP 429 + Retry-After.

## 4. Legal and commercial-reuse status (the decisive section)

This is where the evaluation ends for Baloo's model, independent of data quality. From the API terms at https://finditapp.es/api/terminos (last updated 20 Dec 2026):

- **PROHIBITED: storing data beyond a 72-hour cache** ("Guardar los datos más de 72 horas (cache)," except custom history plans). Baloo's architecture is a **permanent** Postgres catalog deduped on EAN with versioned ingredient profiles and public `/p/[slug]` pages. That is durable persistence, which this clause forbids. The adversarial verifier **refuted** the claim "Baloo may legally store and display this data" precisely on this point.
- **PROHIBITED: redistributing, reselling, publishing or transferring the dataset,** and **offering a competing service/dataset,** and training models that reproduce the dataset. Baloo's public catalog risks the "publish the dataset" and "competing dataset" clauses.
- **PERMITTED: display to your own users,** including in paid products, but only with mandatory visible attribution "Datos de Findit, finditapp.es" (linked) wherever data is shown. So a **live, non-persisted price/EAN lookup with attribution** is allowed; a durable catalog is not.
- **Upstream-rights red flag (unresolved):** the terms say data "se recogen automáticamente de las cadenas" (scraped), finditapp states it has **no agreements with any supermarket,** and the grant is "licencia de uso, no de propiedad sobre los datos." An aggregator that only holds a use-licence to scraped retailer data **cannot grant Baloo reuse rights over the underlying retailer product/label IP it does not itself own.** Liability is capped at the last 3 months of fees and data is "tal cual" (as-is), pushing accuracy and third-party-IP risk onto us.

Honest uncertainty: a bespoke ("a medida") contract *might* lift the 72h cap, but only history is named as custom-coverable, and permanent catalog retention would have to be negotiated explicitly. The upstream-IP question would remain regardless of what finditapp's own contract says.

## 5. Fit vs Baloo's free stack (OFF + Mercadona + own Claude analysis)

**Genuinely adds (in principle):**
- One API spanning 15 chains, including Alcampo/Eroski/DIA, is real breadth convenience no single free source matches, *if* used only as a live lookup.

**Redundant or not delivered:**
- **EAN for own brands of EAN-hiding chains (the actual goal):** evidence says it returns an EAN mainly for **national/global brands**, which are exactly the products OFF/Go-UPC already cover for free. The own-brand gap stays open. The economics verifier **refuted** "cheaper/cleaner way to get EAN data than the alternatives" on this basis.
- **Nutrition:** undocumented object shape; cannot be relied on, and OFF already supplies panels for branded goods.
- **Photos:** single low-info `image`; no match for our existing Mercadona 3600px Hacendado shots.
- **Ingredient interpretation:** irrelevant, Baloo runs its own Claude analysis and needs only raw text, which this field supplies only conditionally and without label-order.
- **Price data:** genuinely finditapp's strength, but **Baloo is a food-ingredient app, not a price comparator,** so prices are not a value driver for us.

## 6. Risks

- **Scraper dependency:** data is scraped, not licensed from retailers, so coverage and continuity depend on finditapp's scraping holding up against each chain's site.
- **Unresolved retailer-IP question:** finditapp cannot license us rights to data it does not own; building a durable public catalog on it carries third-party-IP exposure that the terms explicitly push downstream to us.
- **Coverage gaps:** Bonpreu/Esclat not covered at any price; all label fields nullable and "cuando la cadena los publica," so fill-rate is chain-dependent and likely patchy, the same gap as OFF.
- **Hard legal incompatibility:** 72h cache cap + no-redistribution clause vs our permanent, public, EAN-deduped catalog.
- **Cost for near-zero marginal gain:** ~1,089 EUR/yr for the 3 relevant chains, when the data it reliably returns is already free.

## 7. Recommendation and exactly what to test if you trial it

**Do not sign a paid plan.** The legal blocker alone rules out durable catalog use, and the own-brand-EAN evidence says the paid data would not fill our gap anyway.

**Optional, cost-free step only:** if the team wants to convert the one remaining inference (own-brand EAN emptiness) into a live-API fact before closing this out, request the 14-day trial (no card commitment implied, verify at signup), pick **DIA + Eroski** as the 2 trial chains (the two we most need and can test for free), and run a concrete ~20-real-product coverage test. For a spread of real products, call `GET /v2/products/ean/{ean}` and `GET /v2/products/search` and record, per product, whether it returns:

1. a **populated, non-empty EAN** (13 or 8 digit, not an internal product-id),
2. **complete ingredient text in on-pack label order,** and
3. a **structured nutrition panel** (per-100g keys with units).

Test matrix (aim ~4 each): **Alcampo** own-brand (Alcampo/Auchan), **Eroski** own-brand, **DIA** own-brand (Al Punto / Bonté), plus **Carrefour** own-brand as a fourth EAN-hiding control, and 4 national brands as a positive control. **Bonpreu cannot be tested (not covered).**

Pass bar, decisive: own-brand items of Alcampo/Eroski/DIA/Carrefour must return a real EAN **and** label-order ingredients in a clear majority of cases. Prior evidence predicts they will mostly fail. Even a pass would **not** overturn the SKIP verdict on its own, because the 72h-cache / no-redistribution terms still forbid our catalog use. Treat a trial purely as fact-finding to document *why* we skipped, not as a path to adoption unless a custom contract separately removes the storage and redistribution restrictions in writing.

**Sources:** https://api.finditapp.es/v2/openapi.json · https://finditapp.es/api · https://finditapp.es/api/terminos · https://finditapp.es/aviso-legal · product-page inspections at /product/164174, /product/283570, /product/7521746, /product/21797.
