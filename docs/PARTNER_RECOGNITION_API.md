# Baloo recognition API (partner)

Hand this file to the other developer. They do not need the Flutter app or the rest of the repo.

The API is five HTTPS POST endpoints. Typical flow for one product:

1. Photo of the pack → product identity (`read-label`)
2. Barcode or brand + name → catalog match and ingredient list (`find-ingredients`)
3. `variant_id` or a list of names → plain-language explanations (`explain-ingredients`)

To keep a copy of the catalogue, and to add products we do not have:

4. Products added, updated or removed since a moment (`catalog-changes`)
5. Products with your own ingredient list (`submit-products`)

Call these from **your backend**. Do not put the secret key in a website or mobile client.

---

## Base URL

```
https://rahjnurtpwygtaayzfgi.supabase.co/functions/v1
```

| Endpoint | Purpose |
|---|---|
| `POST /read-label` | Read a product photo (front or ingredient label) |
| `POST /find-ingredients` | Find the product and its ingredient list |
| `POST /explain-ingredients` | Explain ingredients |
| `POST /catalog-changes` | List products added, updated or removed |
| `POST /submit-products` | Save products with their ingredients |

All requests: `Content-Type: application/json`.

---

## Auth

Send both headers on every request:

| Header | What it is |
|---|---|
| `apikey` | Supabase anon key. Required by the gateway. This value is public. |
| `x-recognition-key` | Partner key issued by Baloo for your product. This is the real lock. |

`x-api-key` is accepted as an alias for `x-recognition-key`.

Ask Baloo for two values (private channel, not in this file):

1. The anon key
2. Your product key, starts with `baloo_`. Each product has its own.

Wrong or missing `x-recognition-key` → `401` `{ "error": "Unauthorized" }`.  
If Baloo has not issued any keys yet → `503` `{ "error": "Partner API is not configured" }`.

**Do not** use a Baloo user JWT. **Do not** use the Supabase `service_role` key. **Do not** put `x-recognition-key` in frontend JavaScript. Keep it on your server.

---

## 1. `POST /read-label`

Photo URL → brand, name, size, barcode, and (in ingredients mode) the label list.

### Request

```json
{
  "photo_url": "https://example.com/pack.jpg",
  "mode": "front",
  "locale": "pl",
  "prior": {
    "brand": "Hortex",
    "productName": "Sok pomarańczowy",
    "confidence": "medium"
  }
}
```

| Field | Required | Notes |
|---|---|---|
| `photo_url` | yes | Public HTTPS image URL that OpenAI Vision can fetch |
| `mode` | no | `front` (default) or `ingredients` |
| `locale` | no | Hint for the label language, e.g. `pl`, `en` |
| `prior` | no | Earlier identity if you already know brand/name (refine) |

`prior` fields: `brand`, `productName`, `category`, `sizeValue`, `sizeUnit`, `confidence` (`high` \| `medium` \| `low`).

### Response (`mode: "front"`)

```json
{
  "mode": "front",
  "barcode": "5901234123457",
  "identity": {
    "brand": "Hortex",
    "product_name": "Sok pomarańczowy",
    "category": "juice",
    "size_value": 1,
    "size_unit": "l",
    "confidence": "high",
    "region": null
  },
  "front": { }
}
```

`front` is the raw Vision object (brand, product_name, size, barcode_digits, claims, confidence, …). It can be `null` if the photo was unreadable.

### Response (`mode: "ingredients"`)

Same envelope, plus `label` instead of `front`. `label` includes `ingredients` (`[{ "name", "rank", "percent" }]`), `ingredients_text`, allergens, nutrition, `legible`, and `country` (copied into `identity.region`).

---

## 2. `POST /find-ingredients`

Identity or barcode → catalog match.

Send **one** of:

- `barcode`
- `brand` **and** `product_name`
- `selected_variant_id` (after a `disambiguation` response)

You can send barcode together with brand/name. Optional: `category`, `size_value`, `size_unit`, `locale`, `region`, `confidence`.

```json
{
  "barcode": "5901234123457",
  "brand": "Hortex",
  "product_name": "Sok pomarańczowy",
  "locale": "pl"
}
```

### `status: "found"`

Use `variant_id` for explanations.

```json
{
  "status": "found",
  "variant_id": "2f1c…",
  "display_name": "Sok pomarańczowy 1l",
  "brand": "Hortex",
  "category": "juice",
  "size_value": 1,
  "size_unit": "l"
}
```

### `status: "disambiguation"`

Show `candidates` to the user, then call again with `selected_variant_id` (a catalog UUID or an `off:…` id from the list).

```json
{
  "status": "disambiguation",
  "display_name": "Sok pomarańczowy",
  "brand": "Hortex",
  "candidates": [
    {
      "variant_id": "2f1c…",
      "display_name": "Sok pomarańczowy 1l",
      "brand": "Hortex",
      "confidence": 0.91,
      "size_value": 1,
      "size_unit": "l",
      "has_ingredients": true
    }
  ]
}
```

### `status: "not_found"`

```json
{
  "status": "not_found",
  "fallback": "photograph_ingredients",
  "message": "We couldn't find this barcode with a usable ingredient list.",
  "brand": "Hortex",
  "display_name": "Sok pomarańczowy"
}
```

`not_found` means every source answered and none had the product. If Open Food Facts or another source did not answer, the response is `503` with `code: "temporarily_unavailable"`. Retry it instead of asking for a photo.

Missing input → `400` `{ "error": "barcode, selected_variant_id, or brand + product_name is required" }`.

---

## 3. `POST /explain-ingredients`

### A. After a catalog match (preferred)

Optional `locale` (`en`, `en-GB`, `es`, `pl`, …) returns copy in that language and caches it separately. Region is ignored (`en-GB` → `en`). Omit `locale` to get the stored default (whatever language was written first). The Flutter app does not send `locale`, so its cache stays as-is.

Show `localized_name` when it is present, and `canonical_name` otherwise. `canonical_name` can stay in the pack language. With `locale: en`, `localized_name` is the English name, taken from the Open Food Facts taxonomy id when that id exists (`en:chickpea` → chickpea). An estimated percent is rounded (2.7343 → 2.7). A stated percent is left as printed. A stated percent above 100 is also left as printed, and `percent_note` explains it: “This can exceed 100% because weight is lost during processing.” The formulation sentence does not quote a percentage above 100.

```json
{ "variant_id": "2f1c…", "skip_explanations": false, "locale": "en" }
```

```json
{
  "variant_id": "2f1c…",
  "display_name": "Sok pomarańczowy 1l",
  "brand": "Hortex",
  "category": "juice",
  "profile_id": "…",
  "source_id": "off",
  "ingredients": [
    {
      "id": "…",
      "profile_item_id": "…",
      "canonical_name": "orange juice",
      "original_name": "sok pomarańczowy",
      "rank": 1,
      "percent": null,
      "attributes": [],
      "origin": null,
      "origin_class": "natural",
      "processed_class": "yes",
      "processing_tag": "processed",
      "general_explanation": "…",
      "product_context": "…",
      "significance_note": "…",
      "role_tags": ["base"]
    }
  ]
}
```

Classification is two independent fields. There is no numeric score in this API.

| Field | Values | Meaning |
|---|---|---|
| `origin_class` | `natural`, `artificial`, `unknown` | Where it comes from. Olive oil, maltodextrin, and stevia extract are `natural`. Red 40 and sucralose are `artificial`. |
| `processed_class` | `yes`, `no`, `unknown` | Whether it was materially transformed. Pressing, extracting, refining, fermenting, or a light change such as rolling oats is `yes`. Washing, cleaning, or sorting alone is `no`. An intact food is `no`. |

The axes are independent. Extra virgin olive oil is `natural` and `yes`. Sucralose is `artificial` and `yes`. Do not fold `artificial` into processed. A name that is a dye, numbered colour, synthetic sweetener, or common preservative is stored as `artificial` and `yes` even if the model said otherwise.

`unknown` means the name did not say. Null means this ingredient has not been classified on these axes yet. A normal explain fills a missing classification and does not rewrite the existing explanation. `skip_explanations: true` returns a classification only when it is already stored.

`processing_tag` is the single badge the current app draws, derived from the two fields: `artificial` when the origin is artificial, otherwise `processed` when it was transformed, otherwise `natural`. Draw the two fields on the website.

| Ingredient | `origin_class` | `processed_class` | `processing_tag` |
|---|---|---|---|
| whole peanut | `natural` | `no` | `natural` |
| whole oats | `natural` | `yes` | `processed` |
| olive oil | `natural` | `yes` | `processed` |
| maltodextrin | `natural` | `yes` | `processed` |
| Red 40 | `artificial` | `yes` | `artificial` |
| sucralose | `artificial` | `yes` | `artificial` |

`source_id` on this response is the list being shown: `off`, `llm` (a photo read), `user_submitted`, `go_upc`, or `partner` (sent by the website). Each source keeps its own latest list. The shown list is that one list. Lines are not mixed, and a line does not carry its own source.

Show `localized_name` when it is set, otherwise `original_name`. For an additive stored only by its code, `localized_name` is the readable name, such as “citric acid” for `e330`.

`canonical_name` is the ingredient with qualifiers and geographic origin removed. `original_name` is the pack text. `attributes` are qualifiers such as `organic` or `extra_virgin`. `origin` is the country when the pack states one (`Colombia`, `Italy`), otherwise null. "Italian extra virgin olive oil" is canonical `olive oil`, attribute `extra_virgin`, origin `Italy`, original name `Italian extra virgin olive oil`. A place word that is the food itself stays in the name (`brazil nuts`, `french fries`). An Open Food Facts taxonomy id selects the ingredient when it agrees with the pack. Attributes and origin are stripped before that comparison, so `en:olive-oil` still matches “Italian extra virgin olive oil”. The id is refused only when both names contain a known food word and those words differ, such as salt against `en:sugar`. A translation or an unknown word keeps the id. A refused id is returned as `refused_off_tag` on that line and is not written onto the ingredient. Names already stored in the catalog are not rewritten until that product's list is read again.

`percent_basis` is `product` or `parent` only when the source establishes the denominator: a percent inside an explicit breakdown is `parent`, and a percent on a child in that source's own tree stays `parent`. A percent with no established basis is returned with `percent_basis: null`. Do not render that as “of the product” or “of the ingredient above”. `percent_note` is set only for a stated percent above 100. An estimate is always a share of the product, and is left out (`percent: null`) when it contradicts a printed figure, for example 12.8% malt extract beside 95% wheat.

`percent_of_product` is our calculation, not a printed figure: the share of the whole product. Strawberries at 32.8% of a sauce that is 13% of an ice cream give `percent: 32.8`, `percent_basis: "parent"` and `percent_of_product: 4.26`. It is `null` when any percent needed is missing, estimated, above 100 or has no established basis. Show it as calculated, next to the printed `percent`.

`allergens` keeps what the pack says apart from the ingredient list:

```json
"allergens": {
  "contains": ["milk"],
  "may_contain": ["soybeans"],
  "sources": [
    { "source_id": "partner", "contains": ["milk"], "may_contain": ["soybeans"], "statements": ["Trazas de soja"] }
  ]
}
```

- Codes are the 14 EU allergens: `gluten`, `crustaceans`, `eggs`, `fish`, `peanuts`, `soybeans`, `milk`, `nuts`, `celery`, `mustard`, `sesame`, `sulphites`, `lupin`, `molluscs`.
- `contains` and `may_contain` at the top join every source: one source naming an allergen is enough. `sources` shows who said what. `statements` holds the source's own words or tags.
- `allergens: null` means no source told us. An empty or missing entry never means the product is free of that allergen, so do not show it as “free from”. The codes are read from text automatically: always point people to the pack.

`product_context` and `significance_note` only give an amount (%, mg, µg and so on) that is printed on the pack. A stored text that breaks this is returned as `null` and written again by the next call without `skip_explanations`.

`product_summary` is one neutral sentence about the whole formulation. It is cached. A normal explain call (`skip_explanations: false`) writes it when it is missing. `skip_explanations: true` returns the cache only.

`pending_explanations` is `true` while some line still has no `general_explanation` or `product_context`. Those lines are `null` in that response, and calling again fills only what is missing. The first call for a product generates the text and is slow, later calls read the cache. To show a page quickly, call once with `skip_explanations: true` for the list and nutrition, then call again without it for the text.

`nutrition` is the stored panel for this product, or `null` when we have no panel or when its figures contradict each other (more than 100 g of nutrients in 100 g, or far more energy than the nutrients can give). `find-ingredients` with a barcode picks up corrections made on Open Food Facts, at most once in 30 days, or hourly while the stored figures are wrong. Its `source_id` says where the panel came from, and is `null` for panels saved before we recorded it. A different panel from another source is stored and not shown. Values follow `amount_basis`: `100g` (usual), `100ml`, or `serving`. Older rows were stored per 100 g. `preparation` is `"prepared"` when the source only gives figures for the product made up, such as cocoa powder mixed with milk, and `basis_label` then says “as prepared”. Otherwise it is `null`. Do not show prepared figures as the figures of the powder. `salt_g` is the UK label figure, derived as sodium mg ÷ 400 when the panel printed sodium.

`daily_reference` is the generic UK adult reference intake (the NHS figures used on UK food labels): energy 2000 kcal, fat 70 g, saturates 20 g, carbohydrate 260 g, sugars 90 g, protein 50 g, salt 6 g. Each nutrient includes `percent` of that intake. Fibre is separate: `kind: "recommendation"` against the NHS 30 g a day figure, not a label reference intake. `context` is one neutral sentence stating those shares. It does not say high, low, healthy, or unhealthy, and it is not a traffic-light score. Personal goals and user profiles are not part of this response.

```json
{
  "variant_id": "2f1c…",
  "display_name": "Sok pomarańczowy 1l",
  "brand": "Hortex",
  "category": "juice",
  "profile_id": "…",
  "product_summary": "This juice is orange juice, with a small amount of vitamin C.",
  "nutrition": {
    "amount_basis": "100g",
    "preparation": null,
    "energy_kcal": 42,
    "fat_g": 0.1,
    "sugars_g": 9,
    "salt_g": 0.01,
    "daily_reference": {
      "standard": "uk_adult_ri",
      "name": "UK adult reference intake",
      "basis": "100g",
      "basis_label": "Per 100 g",
      "context": "Per 100 g: energy 2%, fat 0% and sugars 10%. These are shares of the UK adult reference intake.",
      "nutrients": [
        { "id": "energy", "amount": 42, "unit": "kcal", "reference": 2000, "percent": 2, "kind": "reference_intake" }
      ]
    },
    "context_interpretation": null
  },
  "ingredients": []
}
```

`basis_label` lives on `daily_reference`. Ingredient lines keep `original_name`, `attributes`, and `origin`.

Unknown `variant_id` → `404`.

### B. Names only (no catalog row)

```json
{ "ingredients": ["sugar", "salt", "yellow 5"], "locale": "en" }
```

```json
{
  "ingredients": [
    {
      "canonical_name": "sugar",
      "general_explanation": "…",
      "origin_class": "natural",
      "processed_class": "yes",
      "processing_tag": "processed"
    }
  ]
}
```

This path does **not** return product-specific context.

### C. One ingredient

```json
{
  "mode": "general",
  "canonical_name": "sugar"
}
```

`mode`: `general` | `context` | `both`. Context needs `profile_item_id` and usually `variant_id`.

---

## 4. `POST /catalog-changes`

The app and this API use one catalogue. This lists what changed in it, oldest change first, including products identified by a scan in the app.

```json
{ "since": "2026-12-01T00:00:00Z", "limit": 100 }
```

| Field | Notes |
|---|---|
| `cursor` | The `next_cursor` of your previous call. Wins over `since`. |
| `since` | ISO 8601 date, for a first call. Omit both to get the whole catalogue. |
| `limit` | 1 to 500, default 100. |

```json
{
  "products": [
    {
      "variant_id": "2f1c…",
      "barcodes": ["8480000047403"],
      "display_name": "Aceite de oliva virgen extra 1 l",
      "brand": "Hacendado",
      "category": null,
      "size_value": 1000,
      "size_unit": "ml",
      "has_ingredients": true,
      "has_nutrition": true,
      "ingredient_source": "off",
      "first_imported_via": "app",
      "created_at": "2026-12-23T10:54:44.89+00:00",
      "changed_at": "2026-12-23T10:54:45.13+00:00"
    }
  ],
  "removed": [
    { "variant_id": "9a0b…", "reason": "merged", "merged_into": "2f1c…", "changed_at": "…" }
  ],
  "has_more": false,
  "next_cursor": "MjAyNi0…"
}
```

1. Call without a cursor, save `products` by `variant_id`, and apply `removed`.
2. While `has_more` is true, call again with `next_cursor`.
3. Store the last `next_cursor` and start from it next time. An empty page returns the same cursor.

- A product appears once, at its latest change. A change is a new product, barcode, name, brand, size, category, ingredient list or nutrition panel. New explanation text is not a change.
- `removed` with `merged`: move your references to `merged_into`. With `deleted`: drop the product. `merged_into` can itself be merged or deleted later, and then has its own row.
- A product can have several barcodes, or none if it was identified from a photo only.
- A change is listed about 10 seconds after it is made.
- `first_imported_via` is `app`, `web` or `bulk`. It is null for products saved before we recorded it.
- Get the ingredients and texts with `explain-ingredients` and the `variant_id`. `skip_explanations: true` returns the list without generating text.

---

## 5. `POST /submit-products`

Saves products when you already have the barcode, name and ingredients. They are then in the app too. The key needs permission to submit, otherwise the answer is `403`.

```json
{
  "imported_via": "bulk",
  "products": [
    {
      "barcode": "8480000990013",
      "brand": "Hacendado",
      "name": "Galletas",
      "category": "biscuits",
      "size_value": 500,
      "size_unit": "g",
      "ingredients_text": "Harina de trigo 52,5%, azúcar, chocolate 12% (azúcar, pasta de cacao 45%), sal.",
      "nutrition": { "per": "100g", "energy_kcal": 450, "fat_g": 18, "salt_g": 0.5 }
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `imported_via` | no | `bulk` (default) or `web`, when a visitor's action added the product |
| `products` | yes | 1 to 10 per request |
| `barcode` | yes | String. EAN, UPC or GTIN with a valid check digit. Codes a shop prints for itself (starting with 2, 02 or 04) are refused |
| `brand`, `name` | yes | |
| `ingredients_text` | yes | As printed on the pack, any language. HTML tags, `&` and `*` marks, the “Ingredientes:” heading and notes such as “Puede contener…” or “Trazas de…” are removed from the ingredient list. The allergens in the text are kept and come back as `allergens` in `explain-ingredients`, so send the full text. A part with its own list, such as “Salsa de fresa (13%). Ingredientes: …” or “cobertura (52%): …”, becomes a line with its ingredients inside |
| `category`, `size_value`, `size_unit` | no | Send size value and unit together |
| `nutrition` | no | `per` is required: `100g`, `100ml` or `serving`. Then `energy_kcal` or `energy_kj`, `fat_g`, `saturated_fat_g`, `carbs_g`, `sugars_g`, `fiber_g`, `protein_g`, `salt_g` or `sodium_mg`. Add `"prepared": true` for figures of the product made up |

```json
{
  "results": [
    { "barcode": "8480000990013", "status": "created", "variant_id": "ee7f…", "ingredients_shown": true }
  ]
}
```

There is one result per product, in the order you sent them. The response is `200` even when some products were refused, so check each `status`.

| `status` | Meaning |
|---|---|
| `created` | New in the catalogue |
| `updated` | The barcode was known, and your list, nutrition or allergens were saved |
| `unchanged` | We already have exactly this, read the same way. If our reading of the text has improved since, sending it again gives `updated` |
| `invalid` | Not saved. `error` says what to fix |
| `failed` | Not saved completely. Send the same product again |

- Sending the same product again is safe.
- `ingredients_shown: false` means the product already shows a list from Open Food Facts, a pack photo or Go-UPC. Your list is stored beside it and does not replace it. The name and brand of a known product are not changed, but yours are kept on record.
- Your nutrition is used when the product shows your list, or has no nutrition yet.
- No text is generated here. Call `explain-ingredients` with the `variant_id`. For a large import, let it run when someone first opens the product.
- Your own products also come back in `catalog-changes`.

---

## Errors

| Status | Body | Meaning |
|---|---|---|
| 400 | `{ "error": "…" }` | Bad or missing JSON fields |
| 401 | `{ "error": "Unauthorized" }` | Missing/wrong `x-recognition-key` |
| 403 | `{ "error": "This key cannot submit products" }` | The key may only read |
| 404 | `{ "error": "…" }` | Product / profile not found |
| 405 | `{ "error": "Method not allowed" }` | Not POST |
| 500 | `{ "error": "Something went wrong. Please try again." }` | Server failure |
| 503 | `{ "error": "…", "code": "temporarily_unavailable" }` | Our database or a product source did not answer. Retry the same request |
| 503 | `{ "error": "Partner API is not configured" }` | No partner keys issued yet — ask Baloo |

CORS allows browser calls, but the product key must stay on a server. Proxy from your API.

---

## Example (server-side)

```bash
BASE='https://rahjnurtpwygtaayzfgi.supabase.co/functions/v1'
ANON='SUPABASE_ANON_KEY'
SECRET='baloo_yourproduct_…'

curl -sS -X POST "$BASE/read-label" \
  -H "apikey: $ANON" \
  -H "x-recognition-key: $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"photo_url":"https://example.com/pack.jpg","mode":"front","locale":"pl"}'

curl -sS -X POST "$BASE/find-ingredients" \
  -H "apikey: $ANON" \
  -H "x-recognition-key: $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"barcode":"5901234123457","locale":"pl"}'

curl -sS -X POST "$BASE/explain-ingredients" \
  -H "apikey: $ANON" \
  -H "x-recognition-key: $SECRET" \
  -H "Content-Type: application/json" \
  -d '{"variant_id":"VARIANT_UUID","locale":"en"}'
```

---

## Notes for integration

- `photo_url` must be reachable from the internet. A signed URL that expires in a few minutes is fine if Vision can fetch it during the request.
- `read-label` costs a Vision call. `explain-ingredients` may call Claude on cache miss. Cache hits are cheap.
- `find-ingredients` may write a confident match into the shared Baloo catalog. That is intended.
- The Flutter app still uses different URLs (`recognize-product`, `resolve-ingredients`, `explain-ingredient`) and user JWTs. Do not mix the two auth schemes.
- `category` is the first Open Food Facts label, with the `en:` / `fr:` prefix stripped. We do not translate it.
- There is no shop-URL input. A pasted retailer link stays on the website. So do search, ranking, lists, profiles, the feed, “also available at”, and how the page is drawn.
- If something describes or interprets the product itself (identity, ingredients, the formulation sentence, nutrition, the reference intake), it comes from this API.
