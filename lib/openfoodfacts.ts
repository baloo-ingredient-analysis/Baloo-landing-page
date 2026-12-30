// Open Food Facts client + mapper (Order OFF1). The catalog's product source now that scraping
// retailer sites is a dead end (they block us and never publish the barcode). OFF is the free, global
// product database keyed by barcode; we look products up by barcode or name and map them into our
// internal shapes so the existing analysis + ingest pipeline can persist them, independent of any
// retailer. See docs/OFF_CATALOG.md.
//
// No API key. OFF asks for a descriptive User-Agent and gentle use (bulk seeding should use their data
// dumps, not this API). Optional-infra: any network or shape failure returns null / [], never throws —
// so search just serves the existing catalog when OFF is unreachable.

import type { Nutrition } from "./schema";
import { productDedupKey } from "./canonical";
import { cacheGetJson, cacheSetJson } from "./cache";

const OFF_BASE = "https://world.openfoodfacts.org";
const USER_AGENT = "Baloo/1.0 (https://baloo.life; ingredient analysis)";
const OFF_TIMEOUT_MS = 8_000;

/** Upgrade an Open Food Facts image URL to its full-resolution original. OFF serves size variants
 *  (`…front_en.12.100/200/400.jpg`) plus the original `…full.jpg`; the catalog stores a small variant
 *  for fast display, but the share-card compositor needs the full-res source so a cutout isn't upscaled
 *  from a thumbnail (a 400px pack blown up to fill the frame reads as a cheap, mushy sticker). Non-OFF
 *  URLs pass through unchanged. */
export function fullResOffImageUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/(^|\.)openfoodfacts\.org$/i.test(u.hostname)) return url;
    u.pathname = u.pathname.replace(/\.(\d+)\.jpg$/i, ".full.jpg");
    return u.toString();
  } catch {
    return url;
  }
}

// The fields we actually use — keep the payload small (OFF products are large).
const FIELDS = [
  "code", "product_name", "product_name_en", "brands", "quantity", "lang",
  "ingredients", "ingredients_text", "ingredients_text_en", "ingredients_text_es",
  "nutriments", "serving_size", "image_url", "image_front_url",
  "stores_tags", "stores", "countries_tags",
].join(",");

export type OffIngredient = { name: string; percent: string | null };

export type OffProduct = {
  barcode: string;
  name: string;
  brand: string | null;
  quantity: string | null;
  ingredientsText: string | null;
  ingredients: OffIngredient[]; // ordered, label order preserved
  nutrition: Nutrition | null;
  imageUrl: string | null;
  stores: string[];
  countries: string[];
};

// ── Pure mappers (unit-tested) ──────────────────────────────────────────────────────────────────

function firstOf(csv: unknown): string | null {
  if (typeof csv !== "string") return null;
  const first = csv.split(",")[0]?.trim();
  return first || null;
}

function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  // OFF tags look like "en:united-kingdom" or "mercadona" — strip the lang prefix, humanise dashes.
  return tags
    .map((t) => (typeof t === "string" ? t.replace(/^[a-z]{2}:/, "").replace(/-/g, " ").trim() : ""))
    .filter(Boolean);
}

// Pull a trailing "… 13%" or "… 8,7 %" off an ingredient token, returning the name + label percent.
function splitPercent(token: string): OffIngredient {
  const m = token.match(/[\s(]*(\d+(?:[.,]\d+)?)\s*%\s*\)?\s*$/);
  if (m && m.index !== undefined) {
    return { name: token.slice(0, m.index).trim(), percent: `${m[1].replace(",", ".")}%` };
  }
  return { name: token.trim(), percent: null };
}

// Labels put sub-ingredients, allergens and percentages in brackets, so bracket content is never dropped.
function splitIngredientText(text: string): OffIngredient[] {
  return splitTopLevel(text).flatMap(parseToken);
}

// Split on commas outside brackets. A comma between digits is a decimal ("0,6%"). An unclosed bracket
// runs to the end of the text.
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if ("([".includes(text[i])) depth++;
    else if (")]".includes(text[i])) depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[,;]/.test(text[i]) && !/^\d,\d/.test(text.slice(Math.max(0, i - 1), i + 2))) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, text.slice(start)].map((s) => s.trim()).filter(Boolean);
}

function parseToken(token: string): OffIngredient[] {
  let depth = 0;
  let outside = "";
  let inside = "";
  for (const c of token) {
    if ("([".includes(c) && depth++ === 0) outside += " ";
    else if (")]".includes(c)) {
      if (depth > 0 && --depth === 0) inside += ",";
      else if (depth > 0) inside += c;
    } else if (depth > 0) inside += c;
    else outside += c;
  }
  const own = splitPercent(outside.replace(/[.:]+\s*$/, "").replace(/\s+/g, " ").trim());
  const parts: OffIngredient[] = [];
  for (const part of splitTopLevel(inside)) {
    const pct = part.match(/^(\d+(?:[.,]\d+)?)\s*%?$/);
    if (pct && /%/.test(token)) own.percent ??= `${pct[1].replace(",", ".")}%`;
    else parts.push(...parseToken(part));
  }
  own.name = own.name.replace(/\s*%$/, "");
  return withParts(own, parts);
}

// What an additive does ("Sweeteners (sucralose)") or a vague wrapper ("Mix of ..."), never an
// ingredient: its parts say everything. Whole names only: "Ascorbic acid" and "Caramel colour" are
// ingredients. A word missing here costs one extra entry, never a lost one.
const GROUP_WORDS = [
  "emulsifier stabiliser stabilizer thickener sweetener preservative antioxidant humectant acid colour color vitamin mineral",
  "emulgente emulsionante estabilizante estabilizador espesante edulcorante conservante conservador antioxidante colorante humectante acidulante gasificante gelificante vitamina mineral",
  "émulsifiant stabilisant épaississant édulcorant conservateur antioxydant colorant humectant acidifiant gélifiant vitamine minéral",
  "emulsionanti stabilizzanti addensanti edulcoranti conservanti antiossidanti coloranti emulsionante stabilizzante addensante conservante",
  "emulgator emulgatoren stabilisator stabilisatoren verdickungsmittel süßungsmittel konservierungsstoff farbstoff säuerungsmittel säureregulator backtriebmittel",
  "verdikkingsmiddel zoetstof zoetstoffen conserveermiddel kleurstof kleurstoffen zuurteregelaar",
].join(" ").split(" ");
const GROUP_PHRASES = [
  "acidity regulator", "raising agent", "gelling agent", "flour treatment agent", "flavour enhancer", "flavor enhancer",
  "anti-caking agent", "glazing agent", "firming agent", "corrector de acidez", "correcteur d'acidité",
  "poudre à lever", "agent levant", "agente lievitante", "agenti lievitanti",
];
const GROUP_WORD = new RegExp(
  `^(?:(?:natural|artificial) )?(?:${[...GROUP_WORDS, ...GROUP_PHRASES].join("|")})(?:e?s)?$|^(?:mix|mixture|mezcla) (?:of|de) `,
  "i",
);

// One label entry and what its brackets hold, in label order. The parent stays: "Wheat Flour (Calcium,
// Iron)" is flour first, and flour is an allergen.
function withParts(parent: OffIngredient, found: OffIngredient[]): OffIngredient[] {
  const parts = found
    .map((p) => ({ ...p, name: p.name.replace(/^(?:with|con|from)(?: added)?\s+/i, "") }))
    .filter((p) => /\p{L}/u.test(p.name));
  const { name } = parent;
  if (!parts.length) return name ? [parent] : [];
  if (!name) return parts;

  if (GROUP_WORD.test(name)) {
    const vitamin = name.match(/^(vitamin[ae]?)s?$/i)?.[1];
    if (parts.length === 1) parts[0].percent ??= parent.percent;
    return vitamin
      ? parts.map((p) => (/^[a-k]\d*$/i.test(p.name) ? { ...p, name: `${vitamin} ${p.name}` } : p))
      : parts;
  }
  if (parts.length === 1) return [{ name: `${name} (${parts[0].name})`, percent: parent.percent ?? parts[0].percent }];

  // "Vegetable Oils (Sunflower, Palm)": the parts are only names in front of "oil".
  const fat = name.match(/\b(oil|fat)s?$/i)?.[1].toLowerCase();
  const grasa = name.match(/^(aceite|grasa)s?\b/i)?.[1].toLowerCase();
  if (fat) return parts.map((p) => (/\b(oil|fat)s?$/i.test(p.name) ? p : { ...p, name: `${p.name} ${fat}` }));
  if (grasa) return parts.map((p) => (/^(aceite|grasa)/i.test(p.name) ? p : { ...p, name: `${grasa} de ${p.name}` }));

  // "Flour (Wheat Flour, Niacin)": a part already names the parent.
  const named = parts.some((p) => p.name.toLowerCase().endsWith(` ${name.toLowerCase()}`));
  return named ? parts : [parent, ...parts];
}

// FLATTEN compound ingredients (label order preserved). OFF nests the components of a compound under
// it. `withParts` decides whether the parent is a real ingredient that stays or only a group name.
function fromStructured(arr: unknown): OffIngredient[] {
  if (!Array.isArray(arr)) return [];
  const out: OffIngredient[] = [];
  for (const it of arr) {
    if (!it || typeof it !== "object") continue;
    const name = String((it as { text?: unknown }).text ?? "").trim();
    const pctRaw = (it as { percent?: unknown }).percent;
    const percent =
      pctRaw !== undefined && pctRaw !== null && `${pctRaw}`.trim() !== ""
        ? `${`${pctRaw}`.replace(/%/g, "").trim()}%`
        : null;
    out.push(...withParts({ name, percent }, fromStructured((it as { ingredients?: unknown }).ingredients)));
  }
  return out;
}

// Ordered, label-order ingredients — in ANY source language. The analysis translates ingredient names
// to English on the way out (Claude is multilingual), so we no longer reject a Dutch/French/Greek
// product: we just hand over whatever list OFF has. Preference order, best data first:
//   1. Native English/Spanish product → its structured array (clean DECLARED percents).
//   2. An explicit English or Spanish translation text (often still carries inline "13%").
//   3. Otherwise the structured array in its own language (flattened) — translated at analysis time.
//   4. Otherwise the plain ingredients_text in its own language.
// Returns [] only when the product genuinely has no ingredient list. `percent_estimate` is never used.
export function parseOffIngredients(
  raw: {
    ingredients?: unknown;
    ingredients_text?: unknown;
    ingredients_text_en?: unknown;
    ingredients_text_es?: unknown;
  },
  lang?: string,
): OffIngredient[] {
  const enText = typeof raw.ingredients_text_en === "string" ? raw.ingredients_text_en.trim() : "";
  const esText = typeof raw.ingredients_text_es === "string" ? raw.ingredients_text_es.trim() : "";
  const nativeSupported = lang === "en" || lang === "es";

  if (nativeSupported) {
    const out = fromStructured(raw.ingredients);
    if (out.length) return out;
  }
  if (enText) return splitIngredientText(enText);
  if (esText) return splitIngredientText(esText);

  // Any other language — kept, not rejected; names get translated to English during analysis.
  const foreign = fromStructured(raw.ingredients);
  if (foreign.length) return foreign;
  const text = typeof raw.ingredients_text === "string" ? raw.ingredients_text.trim() : "";
  return text ? splitIngredientText(text) : [];
}

// Map OFF's `nutriments` (per-100g/serving keys) into our canonical Nutrition panel. Values are copied
// as printed (stringified), never converted. Missing nutrients are simply omitted. Returns null when
// no recognised nutrient is present.
export function mapOffNutrition(raw: {
  nutriments?: Record<string, unknown>;
  serving_size?: unknown;
}): Nutrition | null {
  const n = raw.nutriments;
  if (!n || typeof n !== "object") return null;

  // [canonical name, OFF base key, unit]
  const MAP: [string, string, string][] = [
    ["Energy", "energy-kcal", "kcal"],
    ["Fat", "fat", "g"],
    ["Saturates", "saturated-fat", "g"],
    ["Carbohydrate", "carbohydrates", "g"],
    ["Sugars", "sugars", "g"],
    ["Fibre", "fiber", "g"],
    ["Protein", "proteins", "g"],
    ["Salt", "salt", "g"],
  ];

  const str = (v: unknown): string | null =>
    v === undefined || v === null || `${v}`.trim() === "" ? null : `${v}`;

  const nutrients = [];
  let anyServing = false;
  for (const [name, key, unit] of MAP) {
    const per100 = str(n[`${key}_100g`]);
    const perServ = str(n[`${key}_serving`]);
    if (per100 === null && perServ === null) continue;
    if (perServ !== null) anyServing = true;
    nutrients.push({ name, per_100g: per100, per_serving: perServ, unit });
  }
  if (!nutrients.length) return null;

  const serving = typeof raw.serving_size === "string" && raw.serving_size.trim() ? raw.serving_size.trim() : null;
  return {
    serving_size: serving,
    per: anyServing ? "both" : "100g",
    nutrients,
  };
}

// Normalise a raw OFF product JSON into our internal shape. Returns null without a usable name (a
// barcode with no name/ingredients is not worth a catalog row).
export function mapOffProduct(raw: Record<string, unknown>): OffProduct | null {
  const barcode = String(raw.code ?? "").replace(/\D/g, "");
  const name = String(raw.product_name_en || raw.product_name || "").trim();
  if (!name) return null;

  return {
    barcode,
    name,
    brand: firstOf(raw.brands),
    quantity: typeof raw.quantity === "string" && raw.quantity.trim() ? raw.quantity.trim() : null,
    ingredientsText:
      (typeof raw.ingredients_text_en === "string" && raw.ingredients_text_en.trim()) ||
      (typeof raw.ingredients_text === "string" && raw.ingredients_text.trim())
        ? String(raw.ingredients_text_en || raw.ingredients_text).trim()
        : null,
    ingredients: parseOffIngredients(raw, typeof raw.lang === "string" ? raw.lang : undefined),
    nutrition: mapOffNutrition(raw),
    imageUrl:
      (typeof raw.image_front_url === "string" && raw.image_front_url) ||
      (typeof raw.image_url === "string" && raw.image_url) ||
      null,
    stores: cleanTags(raw.stores_tags).length ? cleanTags(raw.stores_tags) : (firstOf(raw.stores) ? [firstOf(raw.stores)!] : []),
    countries: cleanTags(raw.countries_tags),
  };
}

// ── Network (optional-infra: null/[] on any failure) ────────────────────────────────────────────

async function offFetch(url: string): Promise<unknown | null> {
  return (await offRequest(url)).data;
}

// `answered` separates "OFF doesn't have it" (404) from "OFF didn't answer" (timeout, or its limit on
// requests per minute). Callers that would store the difference for good need to know which one it was.
async function offRequest(url: string): Promise<{ data: unknown | null; answered: boolean }> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      // Log it: OFF renamed its search fields once and the resulting 400s went unnoticed.
      console.error(`Open Food Facts returned ${res.status} for ${new URL(url).pathname}`);
      return { data: null, answered: res.status === 404 };
    }
    return { data: await res.json(), answered: true };
  } catch {
    return { data: null, answered: false };
  } finally {
    clearTimeout(t);
  }
}

/** Look up ONE product by barcode. Null if OFF doesn't have it or the fetch fails. */
export async function getOffProductByBarcode(barcode: string): Promise<OffProduct | null> {
  return (await lookupOffProduct(barcode)).product;
}

/** Same lookup, also saying whether OFF answered at all. */
export async function lookupOffProduct(
  barcode: string,
): Promise<{ product: OffProduct | null; answered: boolean }> {
  const code = barcode.replace(/\D/g, "");
  if (code.length < 8) return { product: null, answered: true };
  const { data, answered } = await offRequest(`${OFF_BASE}/api/v2/product/${code}.json?fields=${FIELDS}`);
  const body = data as { status?: number; product?: Record<string, unknown> } | null;
  if (!body || body.status !== 1 || !body.product) return { product: null, answered };
  return { product: mapOffProduct(body.product), answered };
}

/** Just the packshot URL for a barcode (image_front_url, else image_url) — fetches only the image
 *  fields, so it's cheap. Null when OFF has no image or the fetch fails. Used to backfill
 *  products.image_url for barcoded products from any flow, so a share-card hero can be generated. */
export async function getOffImageByBarcode(barcode: string): Promise<string | null> {
  const code = barcode.replace(/\D/g, "");
  if (code.length < 8) return null;
  const data = (await offFetch(
    `${OFF_BASE}/api/v2/product/${code}.json?fields=code,image_front_url,image_url`,
  )) as { status?: number; product?: Record<string, unknown> } | null;
  if (!data || data.status !== 1 || !data.product) return null;
  const p = data.product;
  return (
    (typeof p.image_front_url === "string" && p.image_front_url) ||
    (typeof p.image_url === "string" && p.image_url) ||
    null
  );
}

// A lightweight search hit — enough to pick a product, then hydrate the full one by barcode. We use
// OFF's dedicated search service (search-a-licious): ~10x faster than the legacy cgi/search.pl, better
// ranked, and it returns clean JSON (search.pl intermittently returns an HTML error page).
export type OffCandidate = {
  barcode: string;
  name: string;
  brand: string | null;
  quantity: string | null;
  // A short, label-order ingredient preview (first ~70 chars of OFF's ingredients text) so a search
  // card reads as a real product, not a bare name. Every candidate already passed the complete-list
  // gate, so this is always real. Optional: the raw-search/compare path may omit it.
  ingredientsPreview?: string | null;
};

// Live-OFF search result WITH reachability, so a caller can tell "OFF has nothing" (reachable, empty)
// apart from "OFF was unreachable" (timeout/error) and show a retry hint instead of a bare empty state.
export type OffSearchResult = { candidates: OffCandidate[]; reachable: boolean };

const OFF_SEARCH = "https://search.openfoodfacts.org/search";

// Live-OFF search cache TTL (Upstash). Short — OFF content drifts and the query space is large; this
// just absorbs repeated/popular queries and smooths over brief OFF hiccups. No-op without Upstash.
const OFF_SEARCH_CACHE_TTL = 60 * 60; // 1 hour

// Beta markets: Spain + UK ONLY. Two shapes: raw OFF country tags (for search hits) and the
// humanised form `cleanTags` stores on a product (`products.countries`). Keep them in lockstep.
export const BETA_MARKET_TAGS = ["en:spain", "en:united-kingdom"];
export const BETA_MARKET_SLUGS = ["spain", "united kingdom"];

// Products the LABEL itself marks as no longer sold — a shopper can't buy them, so they're noise in
// search (e.g. "…- DESCATALOGADO"). Cross-market wording for "discontinued".
export const DISCONTINUED_NAME_RE =
  /\b(descatalogad|discontinued|no disponible|obsolet|retir[ée]|ausverkauft|vergriffen)\w*/i;

/** A product name worth surfacing: present, not the literal placeholder "undefined", and not marked
 *  discontinued. Shared by the live search gate (`runOffSearch`) AND the data-dump extract so both
 *  reject the same rows — a dump-seeded catalog never gets a product the live flow would hide. */
export function isUsableOffName(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return n !== "" && n.toLowerCase() !== "undefined" && !DISCONTINUED_NAME_RE.test(n);
}

/** True when a product's markets include a beta market. Unknown/empty → true: we don't HIDE products
 *  we have no market data for (e.g. a user scan); only ones we KNOW are foreign (a Finnish Coke). */
export function isBetaMarket(countries: string[] | null | undefined): boolean {
  if (!countries || countries.length === 0) return true;
  return countries.some((c) => BETA_MARKET_SLUGS.includes(c.trim().toLowerCase()));
}

// Map a viewer's ISO country (Vercel geo) to the OFF country tag slug (en:<slug>), so search is
// scoped to the products actually sold where the user is — the same product's ingredients differ by
// market, and a generic query like "pizza" should surface local brands (Casa Tarradellas), not the
// globally-popular ones. Only the markets we care about; unknown → global search.
const COUNTRY_TAG: Record<string, string> = {
  ES: "spain", GB: "united-kingdom", UK: "united-kingdom", US: "united-states",
  FR: "france", DE: "germany", IT: "italy", PT: "portugal", NL: "netherlands",
  BE: "belgium", IE: "ireland", AT: "austria", CH: "switzerland", PL: "poland",
  MX: "mexico", AR: "argentina", CO: "colombia", CL: "chile",
};

/** Search OFF by name → deduped product candidates. Three things make this robust across ALL brands:
 *  (1) we search the viewer's local market AND globally, then merge local-first — so local brands
 *  (Hacendado) surface for a generic query while international brands (Terrasana, mostly non-Spanish on
 *  OFF) are still fully covered; (2) a PRECISE brand-scoped pass (`brandClause`) that leads the
 *  results when the query is a multi-word brand — free-text alone is noisy there ("casa tarradellas"
 *  matches the token "casa" everywhere: ~3400 false hits vs ~70 real ones, so the real products get
 *  buried); (3) NO language filter — a Dutch/French product is kept, and its ingredient names are
 *  translated to English during analysis. We only require a COMPLETE ingredient list, and rank by
 *  popularity so the canonical entry wins and junk sinks. Hydrate a choice via getOffProductByBarcode. */
export async function searchOffCandidatesResult(
  query: string,
  limit = 5,
  country?: string | null,
): Promise<OffSearchResult> {
  const q = query.trim();
  if (q.length < 2) return { candidates: [], reachable: true };

  // Upstash cache: absorb repeated/popular queries and smooth over brief OFF hiccups. Only reachable
  // results are cached (including a reachable-but-empty []), so an unreachable blip is never cached as
  // "no results". No-op without Upstash — then this is exactly the uncached path.
  const cacheKey = `off:search:v2:${(country ?? "").toLowerCase()}:${limit}:${q.toLowerCase()}`;
  const cached = await cacheGetJson<OffCandidate[]>(cacheKey);
  if (cached) return { candidates: cached, reachable: true };

  const localTag = country ? COUNTRY_TAG[country.toUpperCase()] ?? null : null;

  // Three passes in parallel: precise brand-scoped, local free-text, global free-text. The skipped
  // local pass resolves to ok:false so it never contributes to reachability (brand + global always run).
  const [brand, local, global] = await Promise.all([
    runOffSearch(q, { brand: true }),
    localTag
      ? runOffSearch(q, { countryTag: `en:${localTag}` })
      : Promise.resolve({ candidates: [] as OffCandidate[], ok: false }),
    runOffSearch(q, {}),
  ]);
  const reachable = brand.ok || local.ok || global.ok;

  // Lead with the brand set ONLY when the query is a multi-word brand that actually resolves to real
  // products — that's the precision case. For single-token or non-brand queries, free-text already
  // matches the brand field well, so keep the local-first order and just append any brand extras.
  const brandLeads = /\s/.test(q) && brand.candidates.length >= 3;
  const merged = brandLeads
    ? [...brand.candidates, ...local.candidates, ...global.candidates]
    : [...local.candidates, ...global.candidates, ...brand.candidates];

  const out: OffCandidate[] = [];
  const seen = new Set<string>();
  for (const c of merged) {
    const key = productDedupKey(c);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= limit) break;
  }

  if (reachable) await cacheSetJson(cacheKey, out, OFF_SEARCH_CACHE_TTL);
  return { candidates: out, reachable };
}

/** Back-compat helper: just the candidates (seed + offImport callers don't need reachability). */
export async function searchOffCandidates(
  query: string,
  limit = 5,
  country?: string | null,
): Promise<OffCandidate[]> {
  return (await searchOffCandidatesResult(query, limit, country)).candidates;
}

/** One OFF search pass, quality-filtered + popularity-ranked. `brand:true` runs a precise fielded
 *  `brandClause` query; otherwise free-text, optionally scoped to a country. Returns all
 *  passing candidates; the caller merges + dedupes across passes. */
async function runOffSearch(
  query: string,
  opts: { countryTag?: string | null; brand?: boolean } = {},
): Promise<{ candidates: OffCandidate[]; ok: boolean }> {
  // Country scoping (and the brand field) are Lucene clauses INSIDE q. Search-a-licious names these
  // fields `brands` and `countries`; the barcode API (mapOffProduct) still uses the `*_tags` names.
  const lucene = opts.brand
    ? brandClause(query)
    : query + (opts.countryTag ? ` countries:"${opts.countryTag}"` : "");
  const url =
    `${OFF_SEARCH}?q=${encodeURIComponent(lucene)}` +
    `&page_size=25&fields=code,product_name,product_name_en,product_name_es,brands,quantity,states_tags,completeness,popularity_key,countries,ingredients_text,ingredients_text_en,ingredients_text_es`;
  const data = (await offFetch(url)) as { hits?: Record<string, unknown>[] } | null;
  if (!data) return { candidates: [], ok: false }; // fetch failed/timed out → OFF unreachable
  if (!Array.isArray(data.hits)) return { candidates: [], ok: true }; // OFF answered, nothing usable

  // QUALITY GATE: require a COMPLETE ingredient list (so Analyse never dead-ends), drop empty/garbage
  // records, AND require the product to be sold in a BETA MARKET (Spain or UK). The beta serves ES/UK
  // only, so foreign-market clones (a Finnish/German/Chinese Coke Zero) are dropped rather than shown
  // with unfamiliar recipes. Search hits carry raw `countries` tags ("en:finland") — require an
  // explicit ES/UK tag (no market tag at all → drop; an OFF product missing its market is junk here).
  const rows: { c: OffCandidate; pop: number; completeness: number; i: number }[] = [];
  data.hits.forEach((h, i) => {
    const states = Array.isArray(h.states_tags) ? (h.states_tags as unknown[]) : [];
    if (!states.includes("en:ingredients-completed")) return; // must have a full ingredient list
    const completeness = typeof h.completeness === "number" ? h.completeness : 0;
    if (completeness < 0.35) return; // near-empty record → skip

    // Hide only KNOWN-foreign products (tagged, but not a beta market) — a Finnish Coke. An OFF product
    // with NO country tag is kept (unknown → don't hide): OFF's tagging is patchy, and dropping every
    // untagged product wrongly buries Spanish brands (Casa Tarradellas) whose entries lack the tag.
    // Same rule as the catalog gate (isBetaMarket), just on raw tags.
    const ctags = Array.isArray(h.countries) ? (h.countries as unknown[]).map(String) : [];
    if (ctags.length > 0 && !ctags.some((t) => BETA_MARKET_TAGS.includes(t))) return; // known-foreign

    const barcode = String(h.code ?? "").replace(/\D/g, "");
    // Prefer an ES/EN product name so the card reads cleanly; fall back to the default name.
    const name = String(h.product_name_en || h.product_name_es || h.product_name || "")
      .replace(/\s+/g, " ")
      .trim();
    if (barcode.length < 8 || !isUsableOffName(name)) return; // present, not "undefined", not discontinued

    const brand = cleanOffBrand(h.brands);
    const pop = typeof h.popularity_key === "number" ? h.popularity_key : 0;
    const quantity = typeof h.quantity === "string" && h.quantity.trim() ? h.quantity.trim() : null;
    // A short ingredient preview for the card — prefer EN/ES text, fall back to the default-language
    // text. The gate above guarantees a complete list exists, so this is always a real preview.
    const rawIngredients = String(
      (typeof h.ingredients_text_en === "string" && h.ingredients_text_en) ||
        (typeof h.ingredients_text_es === "string" && h.ingredients_text_es) ||
        (typeof h.ingredients_text === "string" && h.ingredients_text) ||
        "",
    )
      .replace(/\s+/g, " ")
      .trim();
    const ingredientsPreview = rawIngredients
      ? rawIngredients.length > 70
        ? `${rawIngredients.slice(0, 69).trimEnd()}…`
        : rawIngredients
      : null;
    rows.push({ c: { barcode, name, brand, quantity, ingredientsPreview }, pop, completeness, i });
  });

  // Canonical/most-scanned first, then best-filled — surfaces the real product, buries dupes.
  rows.sort((a, b) => b.pop - a.pop || b.completeness - a.completeness || a.i - b.i);
  return { candidates: rows.map((r) => r.c), ok: true };
}

// A raw OFF hit for the side-by-side comparison tool — carries the diagnostic fields the filter would
// normally act on (so we can SEE why a row would be kept or dropped).
export type OffRawCandidate = OffCandidate & {
  completeness: number;
  hasIngredients: boolean; // states_tags includes en:ingredients-completed
  lang: string;
};

/** A raw OFF search result — the candidates PLUS the total count OFF reports for the query (so the
 *  /compare tool can show "178 in OFF, showing 25" and compare recall/precision across query modes). */
export type OffRawResult = { total: number; candidates: OffRawCandidate[]; queried: string };

/** Normalise a brand name to OFF's brand slug: accents folded, lowercased, non-alphanumerics
 *  collapsed to dashes ("Casa Tarradellas" -> "casa-tarradellas", "Nestlé" -> "nestle"). This is the
 *  key to a PRECISE brand search — the brand-search experiment (Jitain's Possibility 1/2). */
export function normalizeBrandTag(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip diacritics
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The precise brand query. OFF matches brand tags exactly, case included, and files one brand under
 *  several spellings ("casa-tarradellas" 17 products, "Casa Tarradellas" 47), so ask for each. */
export function brandClause(query: string): string {
  const typed = query.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
  const spellings = new Set([normalizeBrandTag(typed), typed, titleCase(typed)].filter(Boolean));
  return `brands:(${[...spellings].map((b) => `"xx:${b}"`).join(" OR ")})`;
}

function titleCase(s: string): string {
  return s.replace(/(^|\s)(\p{L})/gu, (_, gap: string, ch: string) => gap + ch.toUpperCase());
}

/** Display name for a search hit's brand: "xx:Tesco" -> "Tesco", "xx:jamie-oliver" -> "Jamie Oliver". */
export function cleanOffBrand(brands: unknown): string | null {
  const first = Array.isArray(brands) ? brands[0] : firstOf(brands);
  if (typeof first !== "string") return null;
  const name = first.replace(/^[a-z]{2}:/, "").trim();
  if (!name) return null;
  return name === name.toLowerCase() ? titleCase(name.replace(/-/g, " ")) : name;
}

/** UNFILTERED OFF search (comparison tool, per Jitain): exactly what search-a-licious returns for the
 *  query, in OFF's own rank order — NO quality gate, NO dedup, NO country scope. `mode` picks the query
 *  shape being compared:
 *    • "text"  — free-text `q=<query>` (what the live pipeline uses).
 *    • "brand" — fielded `brandClause` query: precise brand match. On multi-word brands
 *                free-text is noisy (matches the token "casa" everywhere → thousands of false hits),
 *                while the brand tag returns only that brand's products.
 *  Only floor: a row needs a barcode + name to render. */
export async function searchOffRaw(
  query: string,
  mode: "text" | "brand" = "text",
  limit = 25,
): Promise<OffRawResult> {
  const raw = query.trim();
  if (raw.length < 2) return { total: 0, candidates: [], queried: "" };
  const lucene = mode === "brand" ? brandClause(raw) : raw;
  const url =
    `${OFF_SEARCH}?q=${encodeURIComponent(lucene)}` +
    `&page_size=${Math.min(Math.max(limit, 1), 50)}` +
    `&fields=code,product_name,product_name_en,brands,quantity,lang,states_tags,completeness,popularity_key`;
  const data = (await offFetch(url)) as { hits?: Record<string, unknown>[]; count?: number } | null;
  if (!data || !Array.isArray(data.hits)) return { total: 0, candidates: [], queried: lucene };

  const total = typeof data.count === "number" ? data.count : data.hits.length;
  const out: OffRawCandidate[] = [];
  for (const h of data.hits) {
    const barcode = String(h.code ?? "").replace(/\D/g, "");
    const name = String(h.product_name_en || h.product_name || "").replace(/\s+/g, " ").trim();
    if (barcode.length < 8 || !name) continue; // still need something to show

    const brand = cleanOffBrand(h.brands);
    const quantity = typeof h.quantity === "string" && h.quantity.trim() ? h.quantity.trim() : null;
    const states = Array.isArray(h.states_tags) ? (h.states_tags as unknown[]) : [];
    const completeness = typeof h.completeness === "number" ? h.completeness : 0;
    const lang = typeof h.lang === "string" ? h.lang : "";
    out.push({
      barcode,
      name,
      brand,
      quantity,
      completeness,
      hasIngredients: states.includes("en:ingredients-completed"),
      lang,
    });
    if (out.length >= limit) break;
  }
  return { total, candidates: out, queried: lucene };
}
