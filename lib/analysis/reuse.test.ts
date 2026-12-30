import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb } from "../db/testDb";

const mocks = vi.hoisted(() => ({ dbi: null as unknown, analyse: vi.fn() }));
vi.mock("../db", () => ({ db: () => mocks.dbi }));
vi.mock("./pipeline", () => ({ analyseIngredients: mocks.analyse }));
vi.mock("../openfoodfacts", () => ({ getOffImageByBarcode: async () => null }));

import { analyseAndCache } from "../apiV1Analysis";
import { ingestAnalysis } from "../ingest";

const tesco = ["Tomatoes", "Water"];
const ocado = ["Tomatoes", "Cream (milk)", "Wheat flour"];

describe("reusing a stored analysis", () => {
  let pg: PGlite;
  const rows = async (q: string) => (await pg.query<Record<string, unknown>>(q)).rows;
  const call = async (retailer: string | null, list: string[], over: { name?: string; barcode?: string } = {}) => {
    const { response, persist } = await analyseAndCache({
      name: "Tomato Soup", retailer, ingredients_list: list, percentages: [], ...over,
    });
    if (persist) await ingestAnalysis(persist);
    return { cache: response.cache, names: response.ingredients.map((i) => i.name) };
  };

  beforeAll(async () => {
    const t = await createTestDb();
    pg = t.pg;
    mocks.dbi = t.dbi;
  }, 120_000);
  beforeEach(async () => {
    await pg.exec("truncate products, ingredients cascade");
    mocks.analyse.mockReset();
    mocks.analyse.mockImplementation(async (i: { ingredients_list: string[] }) => ({
      ingredients: i.ingredients_list.map((name) => ({ name, what_it_is: "What.", why_its_here: "Why." })),
      product_summary: "A summary.",
    }));
  });

  it("does not show one shop's ingredients for another shop's product with the same name", async () => {
    expect(await call("Tesco", tesco)).toEqual({ cache: "miss", names: tesco });
    expect(await call("Ocado", ocado)).toEqual({ cache: "miss", names: ocado });
    // Both are stored, each with its own list and its own shop, and both are found again.
    expect(await call("Tesco", tesco)).toEqual({ cache: "hit", names: tesco });
    expect(await call("Ocado", ocado)).toEqual({ cache: "hit", names: ocado });
    expect(mocks.analyse).toHaveBeenCalledTimes(2);
    expect(
      await rows("select p.canonical_key, o.retailer from offers o join products p on p.id = o.product_id order by 1"),
    ).toEqual([
      { canonical_key: "bn:tomato soup", retailer: "Tesco" },
      { canonical_key: "bn:tomato soup~ocado", retailer: "Ocado" },
    ]);
  });

  it("reuses the analysis when another shop has the same label", async () => {
    await call("Tesco", tesco);
    expect(await call("Ocado", ["Tomatoes (90%)", "Water"])).toEqual({ cache: "hit", names: tesco });
  });

  it("answers but stores nothing when a different label has no safe place", async () => {
    await call("Tesco", tesco);
    expect(await call("Tesco", ocado)).toEqual({ cache: "miss", names: ocado });
    expect(await call(null, ocado)).toEqual({ cache: "miss", names: ocado });
    expect(await rows("select canonical_key from products")).toEqual([{ canonical_key: "bn:tomato soup" }]);
  });

  it("still trusts a barcode", async () => {
    await call("Tesco", tesco, { barcode: "5000000000017" });
    expect(await call("Ocado", ocado, { barcode: "5000000000017" })).toEqual({ cache: "hit", names: tesco });
  });
});
