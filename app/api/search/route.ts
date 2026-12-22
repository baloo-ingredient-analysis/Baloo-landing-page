import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { searchAll } from "@/lib/db/queries/search";
import { searchOffCandidatesResult } from "@/lib/openfoodfacts";
import { productDedupKey, normalizeName } from "@/lib/canonical";
import { embedText } from "@/lib/embeddings";
import { checkLimit, clientIp, tooMany } from "@/lib/ratelimit";
import { MAX_TEXT } from "@/lib/validate";

export const runtime = "nodejs";

// Site search (Order G5 + SS3 + OFF4): public read. Returns three groups:
//  - products: already in our catalog (instant, full breakdown) — HYBRID semantic+keyword when
//    embeddings are configured, keyword otherwise;
//  - lists: public community lists;
//  - off: live Open Food Facts candidates NOT yet in our catalog — so search covers the whole OFF
//    database, not just what's been analysed. Picking one analyses it on demand (/api/off/lookup).
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").slice(0, MAX_TEXT.searchQuery);
  const dbi = db();
  if (!dbi || q.trim().length < 2)
    return NextResponse.json({ products: [], lists: [], off: [], offError: false });

  // Always limited: even keyword-only, each search queries Postgres and calls Open Food Facts.
  const rl = await checkLimit("search", clientIp(req));
  if (!rl.ok) return tooMany(rl.reset);

  // Viewer country: Vercel geo in prod (country-level, no PII); OFF_DEFAULT_COUNTRY as a fallback for
  // local dev / a beta default market. Scopes OFF search to that market + the GR4 geo tiebreak.
  const country = req.headers.get("x-vercel-ip-country") || process.env.OFF_DEFAULT_COUNTRY || null;

  // Catalog + OFF in parallel, with the query embedding (null when disabled) as the catalog's first
  // step, so it never delays the OFF call. OFF is optional-infra (returns [] on failure).
  // OFF candidates prefer the viewer's local market (same product, different ingredients per country).
  const [{ products, lists }, offResult] = await Promise.all([
    embedText(q).then((queryEmbedding) => searchAll(dbi, q, 10, queryEmbedding, country)),
    searchOffCandidatesResult(q, 12, country),
  ]);
  const offRaw = offResult.candidates;

  // Collapse near-duplicate SKUs of the SAME product across the unified list (catalog first, then OFF)
  // so size/format/case/accent variants of one drink don't flood a query. Catalog wins — it has the
  // full breakdown. `seen` accumulates across both sources; OFF is also deduped by barcode against the
  // catalog. Genuinely different products keep distinct names, so they still show separately.
  // The query's own words carry no identity for THIS search (every "oatly" hit says "oatly"), so we
  // strip them before deduping — collapsing "Oatly Oat Drink Barista" into "Oat Drink Barista".
  const qTokens = new Set(normalizeName(q).split(" ").filter(Boolean));
  const seen = new Set<string>();
  const dedupProducts = products.filter((p) => {
    const k = productDedupKey({ name: p.name, brand: p.brand }, qTokens);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const known = new Set(products.map((p) => p.barcode).filter(Boolean));
  const off: typeof offRaw = [];
  for (const c of offRaw) {
    if (known.has(c.barcode)) continue;
    const k = productDedupKey(c, qTokens);
    if (seen.has(k)) continue;
    seen.add(k);
    off.push(c);
    if (off.length >= 12) break;
  }

  // CROSS-GROUP ranking by how much of the query each result matches (name + brand), so a strong OFF
  // match can lead a weak catalog one — for "coca cola zero" the exact "…Zero" hits rank above regular
  // Coca-Cola / "…Energy" regardless of source. Catalog wins TIES (its result is instant — already
  // analysed), and equal-coverage items otherwise keep their source relevance/popularity order. The
  // `rank` we emit lets the client interleave the two lists it renders. Brand-only query → all tie → the
  // existing catalog-first order is preserved.
  // Coverage = fraction of query tokens present in a field. We rank by NAME coverage first, then BRAND
  // coverage — so a real "Nutella…"-named product beats a jam that only has "Nutella" in its (often
  // mislabeled) brand field, demoting that brand-only junk below the fold. Pure brand queries (oatly,
  // casa tarradellas — nothing has the brand in the name) tie at name-cov 0 / brand-cov 1, so their
  // existing order is preserved. Catalog wins remaining ties (instant result) via the stable index.
  const cov = (text?: string | null) => {
    if (!qTokens.size) return 1;
    const hay = new Set(normalizeName(text ?? "").split(" "));
    let n = 0;
    for (const t of qTokens) if (hay.has(t)) n++;
    return n / qTokens.size;
  };
  const combined = [...dedupProducts, ...off]; // catalog indices first → they win ties via stable sort
  const rankOf = new Map<number, number>();
  combined
    .map((r, i) => ({ i, nameCov: cov(r.name), brandCov: cov(r.brand) }))
    .sort((a, b) => b.nameCov - a.nameCov || b.brandCov - a.brandCov || a.i - b.i)
    .forEach((o, r) => rankOf.set(o.i, r));

  return NextResponse.json({
    products: dedupProducts.map((p, i) => ({
      id: p.id, name: p.name, brand: p.brand, slug: p.slug, rank: rankOf.get(i) ?? i,
    })),
    lists: lists.map((l) => ({
      id: l.id,
      slug: l.slug,
      title: l.title,
      isPublic: l.isPublic,
      itemCount: l.itemCount,
      likeCount: l.likeCount, // L8: likes are public; saveCount stays server-side (private signal)
      ownerHandle: l.ownerHandle,
    })),
    off: off.map((c, j) => ({ ...c, rank: rankOf.get(dedupProducts.length + j) ?? Infinity })), // [{ barcode, name, brand, ingredientsPreview, rank }]
    // True when the live OFF call was UNREACHABLE (timeout/error), vs simply finding nothing — so the
    // client can offer a retry instead of a bare "no results" when the catalog is thin.
    offError: !offResult.reachable,
  });
}
