import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "./db";
import { createTestDb } from "./db/testDb";

const mocks = vi.hoisted(() => ({
  dbi: null as unknown,
  catalogChanges: vi.fn(),
  explainProduct: vi.fn(),
  getOff: vi.fn(),
}));
vi.mock("./db", () => ({ db: () => mocks.dbi }));
vi.mock("./recognition/client", () => ({
  catalogChanges: mocks.catalogChanges,
  explainProduct: mocks.explainProduct,
}));
vi.mock("./openfoodfacts", async (original) => ({
  ...(await original<typeof import("./openfoodfacts")>()),
  lookupOffProduct: mocks.getOff,
  getOffImageByBarcode: async () => null,
}));

import { importEngineProducts, pullEngineChanges, skipReason } from "./engineSync";
import { ingestAnalysis } from "./ingest";

const item = (id: string, over: Record<string, unknown> = {}) => ({
  variant_id: id,
  barcodes: ["8410000000017"],
  display_name: `Product ${id}`,
  brand: "Brand",
  has_ingredients: true,
  ingredient_source: "llm",
  first_imported_via: "app" as const,
  changed_at: "2026-12-24T10:00:00.123456+00:00",
  ...over,
});
const page = (products: unknown[], over: Record<string, unknown> = {}) => ({
  products, removed: [], has_more: false, next_cursor: "c1", ...over,
});
const explained = (...names: string[]) => ({
  pending_explanations: false,
  product_summary: "A summary.",
  ingredients: names.map((canonical_name) => ({ canonical_name, general_explanation: "What.", product_context: "Why." })),
});
const RUN = { limit: 50, budgetMs: 50_000 };

describe("shared catalogue sync", () => {
  let pg: PGlite;
  let dbi: Db;
  const rows = async (q: string) => (await pg.query<Record<string, unknown>>(q)).rows;

  beforeAll(async () => {
    ({ pg, dbi } = await createTestDb());
    mocks.dbi = dbi;
  }, 120_000);
  beforeEach(async () => {
    await pg.exec("truncate engine_products, engine_sync_state, products, ingredients cascade");
    mocks.getOff.mockResolvedValue({ product: null, answered: true });
    mocks.explainProduct.mockResolvedValue(explained("water", "salt"));
  });
  afterEach(() => vi.clearAllMocks());

  it("queues changes, saves the cursor and resumes from it", async () => {
    mocks.catalogChanges
      .mockResolvedValueOnce(page([item("a")], { has_more: true, next_cursor: "c1" }))
      .mockResolvedValueOnce(page([item("b", { first_imported_via: "bulk" })], { next_cursor: "c2" }));
    expect(await pullEngineChanges(dbi)).toEqual({ ok: true, changed: 2, removed: 0, complete: true });
    expect(await rows("select variant_id, status, reason from engine_products order by 1")).toEqual([
      { variant_id: "a", status: "pending", reason: null },
      { variant_id: "b", status: "skipped", reason: "bulk" },
    ]);

    mocks.catalogChanges.mockResolvedValueOnce(page([], { next_cursor: "c2" }));
    await pullEngineChanges(dbi);
    expect(mocks.catalogChanges.mock.calls[2][0]).toEqual({ cursor: "c2" });
  });

  it("keeps the cursor when a page fails, and stops if the engine repeats a cursor", async () => {
    mocks.catalogChanges
      .mockResolvedValueOnce(page([item("a")], { has_more: true }))
      .mockResolvedValueOnce(null);
    expect(await pullEngineChanges(dbi)).toMatchObject({ ok: false, changed: 1 });
    expect(await rows("select cursor from engine_sync_state")).toEqual([{ cursor: "c1" }]);

    mocks.catalogChanges.mockResolvedValueOnce(page([], { has_more: true }));
    expect(await pullEngineChanges(dbi)).toMatchObject({ ok: false });
  });

  it("imports a queued product with its full list, once", async () => {
    mocks.catalogChanges.mockResolvedValue(page([item("a")]));
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ imported: 1, left: 0 });
    expect(await rows("select name, barcode, source, analysis_status from products")).toEqual([
      { name: "Product a", barcode: "8410000000017", source: "baloo_app", analysis_status: "done" },
    ]);
    expect(await rows("select rank, name from ingredient_profile_items order by rank")).toEqual([
      { rank: 1, name: "water" }, { rank: 2, name: "salt" },
    ]);

    await pullEngineChanges(dbi); // the same page again
    await importEngineProducts(dbi, RUN);
    expect(mocks.explainProduct).toHaveBeenCalledTimes(1);
  });

  it("stores a new version when the engine's list changes, and keeps the old one", async () => {
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a")]));
    await pullEngineChanges(dbi);
    await importEngineProducts(dbi, RUN);

    mocks.catalogChanges.mockResolvedValueOnce(page([item("a", { changed_at: "2026-12-25T10:00:00Z" })]));
    mocks.explainProduct.mockResolvedValue(explained("water", "sugar", "salt"));
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ updated: 1 });
    expect(
      await rows(`select p.version, p.is_active, count(*)::int n from ingredient_profiles p
        join ingredient_profile_items i on i.profile_id = p.id group by 1, 2 order by 1`),
    ).toEqual([{ version: 1, is_active: false, n: 2 }, { version: 2, is_active: true, n: 3 }]);
  });

  it("shows no nutrition when the engine has none, even if Open Food Facts does", async () => {
    const wrong = { serving_size: null, per: "100g", nutrients: [{ name: "Energy", unit: "kcal", per_100g: "9999", per_serving: null }] };
    mocks.getOff.mockResolvedValue({ answered: true, product: { countries: ["spain"], imageUrl: null, nutrition: wrong } });
    const panels = () => rows("select nutrients->0->>'per_100g' kcal from nutrition");

    mocks.catalogChanges.mockResolvedValueOnce(page([item("a")]));
    mocks.explainProduct.mockResolvedValueOnce({ ...explained("water"), nutrition: { amount_basis: "100g", energy_kcal: 46 } });
    await pullEngineChanges(dbi);
    await importEngineProducts(dbi, RUN);
    expect(await panels()).toEqual([{ kcal: "46" }]);

    // The engine later withdraws the panel: ours is removed, not kept or replaced.
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a", { changed_at: "2026-12-25T10:00:00Z" })]));
    mocks.explainProduct.mockResolvedValueOnce({ ...explained("water"), nutrition: null });
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ updated: 1 });
    expect(await panels()).toEqual([]);
  });

  it("links a product we had already analysed and leaves its analysis alone", async () => {
    await ingestAnalysis({
      product_name: "Ours", barcode: "8410000000017", source: "mercadona",
      ingredients: [{ name: "Oats", origin: "natural", processed: "yes", tag: "Processed", role: "Base", what_it_is: "x", why_its_here: "y", percentage: null, percentage_note: null }],
    });
    for (const changed_at of ["2026-12-24T10:00:00Z", "2026-12-25T10:00:00Z"]) {
      mocks.catalogChanges.mockResolvedValueOnce(page([item("a", { changed_at })]));
      await pullEngineChanges(dbi);
      expect(await importEngineProducts(dbi, RUN)).toMatchObject({ linked: 1, updated: 0 });
    }
    expect(mocks.explainProduct).not.toHaveBeenCalled();
    expect(await rows("select name, source from products")).toEqual([{ name: "Ours", source: "mercadona" }]);
  });

  it("never stores half-written explanations, and gives up after five tries", async () => {
    mocks.catalogChanges.mockResolvedValue(page([item("a")]));
    mocks.explainProduct.mockResolvedValue({ ...explained("water"), pending_explanations: true });
    await pullEngineChanges(dbi);
    for (let i = 0; i < 4; i++) expect(await importEngineProducts(dbi, RUN)).toMatchObject({ retry: 1, left: 1 });
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ failed: 1, left: 0 });
    expect(await rows("select id from products")).toEqual([]);
  });

  it("skips products only sold outside Spain and the UK, and credits Open Food Facts", async () => {
    const off = { countries: ["poland"], imageUrl: "https://images.openfoodfacts.org/x.jpg", nutrition: null };
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a"), item("b", { barcodes: ["5000000000029"] })]));
    mocks.getOff.mockImplementation(async (code: string) =>
      ({ answered: true, product: code === "5000000000029" ? { ...off, countries: ["spain"] } : off }));
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ skipped: 1, imported: 1 });
    expect(await rows("select name, source, countries from products")).toEqual([
      { name: "Product b", source: "open_food_facts", countries: ["spain"] },
    ]);
  });

  it("keeps our page when the engine merges a product, and hands the link over", async () => {
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a", { barcodes: [] })]));
    await pullEngineChanges(dbi);
    await importEngineProducts(dbi, RUN);

    mocks.catalogChanges.mockResolvedValueOnce(
      page([item("b", { display_name: "Other name" })], {
        removed: [{ variant_id: "a", reason: "merged", merged_into: "b", changed_at: "2026-12-25T10:00:00Z" }],
      }),
    );
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ updated: 1, imported: 0 });
    expect(await rows("select name from products")).toEqual([{ name: "Product a" }]);
  });

  it("leaves products queued, with no attempt used, when Open Food Facts doesn't answer", async () => {
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a")]));
    mocks.getOff.mockResolvedValue({ product: null, answered: false });
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, RUN)).toMatchObject({ waiting: 1, imported: 0, left: 1 });
    expect(mocks.explainProduct).not.toHaveBeenCalled();
    expect(await rows("select status, attempts from engine_products")).toEqual([{ status: "pending", attempts: 0 }]);
  });

  it("starts nothing when there is no time left", async () => {
    mocks.catalogChanges.mockResolvedValueOnce(page([item("a")]));
    await pullEngineChanges(dbi);
    expect(await importEngineProducts(dbi, { limit: 5, budgetMs: 5_000 })).toMatchObject({ imported: 0, left: 1 });
  });
});

describe("skipReason", () => {
  it("requires a full ingredient list and a name, and leaves bulk submissions out", () => {
    expect(skipReason(item("a"))).toBeNull();
    expect(skipReason(item("a", { has_ingredients: false }))).toBe("no_ingredients");
    expect(skipReason(item("a", { display_name: " " }))).toBe("no_name");
    expect(skipReason(item("a", { first_imported_via: "bulk" }))).toBe("bulk");
    expect(skipReason(item("a", { first_imported_via: null }))).toBeNull();
  });
});
