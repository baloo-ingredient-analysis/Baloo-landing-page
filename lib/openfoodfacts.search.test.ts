import { afterEach, describe, expect, it, vi } from "vitest";
import { brandClause, cleanOffBrand, searchOffCandidatesResult } from "./openfoodfacts";

// Shape mirrors a real search.openfoodfacts.org hit (Dec 2026): `brands` and `countries` are arrays of
// prefixed tags. The old `brands_tags` / `countries_tags` are gone and querying them is an HTTP 400.
const hit = (over: Record<string, unknown>) => ({
  code: "5052004706292",
  product_name: "Green Pesto",
  brands: ["xx:Tesco"],
  countries: ["en:united-kingdom"],
  states_tags: ["en:ingredients-completed"],
  completeness: 0.9,
  popularity_key: 1,
  ingredients_text: "Basil, oil",
  ...over,
});

function mockOff(respond: (lucene: string) => { status: number; hits?: unknown[] }) {
  const queries: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    queries.push(q);
    const { status, hits } = respond(q);
    return new Response(JSON.stringify({ hits: hits ?? [] }), { status });
  });
  return queries;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("brandClause", () => {
  it("covers the spellings OFF files one brand under, and never the removed field", () => {
    expect(brandClause("casa tarradellas")).toBe(
      'brands:("xx:casa-tarradellas" OR "xx:casa tarradellas" OR "xx:Casa Tarradellas")',
    );
  });
  it("cannot be broken out of with quotes or backslashes", () => {
    expect(brandClause('oat"ly\\')).toBe('brands:("xx:oat-ly" OR "xx:oat ly" OR "xx:Oat Ly")');
  });
});

describe("cleanOffBrand", () => {
  it("strips the tag prefix and humanises slugs, leaving real casing alone", () => {
    expect(cleanOffBrand(["xx:Tesco"])).toBe("Tesco");
    expect(cleanOffBrand(["xx:jamie-oliver"])).toBe("Jamie Oliver");
    expect(cleanOffBrand(["xx:Coca-Cola"])).toBe("Coca-Cola");
    expect(cleanOffBrand("Nutella,Ferrero")).toBe("Nutella");
    expect(cleanOffBrand([])).toBeNull();
    expect(cleanOffBrand(undefined)).toBeNull();
  });
});

describe("searchOffCandidatesResult", () => {
  it("drops products known to be sold only outside Spain/UK, keeps unknown markets", async () => {
    mockOff(() => ({
      status: 200,
      hits: [
        hit({}),
        hit({ code: "4070765068870", product_name: "Walnuss Pesto", countries: ["en:germany"] }),
        hit({ code: "8410762840059", product_name: "Pesto Rosso", countries: undefined }),
      ],
    }));
    const { candidates } = await searchOffCandidatesResult("pesto", 12, "ES");
    expect(candidates.map((c) => c.name).sort()).toEqual(["Green Pesto", "Pesto Rosso"]);
    expect(candidates[0].brand).toBe("Tesco");
  });

  it("queries only fields OFF still has", async () => {
    const queries = mockOff(() => ({ status: 200 }));
    await searchOffCandidatesResult("pesto", 12, "ES");
    expect(queries).toContain('pesto countries:"en:spain"');
    expect(queries.join(" ")).not.toMatch(/_tags/);
  });

  it("logs a rejected query instead of failing silently", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    mockOff((q) => ({ status: q.startsWith("brands:") ? 400 : 200, hits: [hit({})] }));
    const res = await searchOffCandidatesResult("pesto", 12, "ES");
    expect(res.reachable).toBe(true);
    expect(res.candidates).toHaveLength(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("400"));
  });
});
