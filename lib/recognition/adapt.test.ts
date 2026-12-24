import { describe, it, expect } from "vitest";
import { adaptAxes, adaptExplain, adaptNutrition, adaptPercent, adaptRole } from "./adapt";
import type { EngineIngredient, ExplainResponse } from "./types";

// A representative response (shaped like the real explain-ingredients output seen in stress testing).
const sample: ExplainResponse = {
  variant_id: "v1",
  display_name: "Hummus Classic 240 g",
  brand: "Hacendado",
  category: "Classic hummus",
  product_summary: "This hummus is made primarily from chickpeas, with sunflower oil and a preservative.",
  nutrition: {
    amount_basis: "100g",
    energy_kcal: 300,
    fat_g: 24,
    saturated_fat_g: 2.5,
    carbs_g: 12,
    sugars_g: 1,
    fiber_g: 5,
    protein_g: 7,
    salt_g: 1.1,
    daily_reference: { standard: "uk_adult_ri", context: "…", nutrients: [{ id: "energy", amount: 300, unit: "kcal", reference: 2000, percent: 15 }] },
  },
  ingredients: [
    { canonical_name: "garbanzos", localized_name: "chickpeas", rank: 1, percent: 59, percent_type: "stated", processing_tag: "natural", general_explanation: "Chickpeas are a legume.", product_context: "The base of this hummus.", significance_note: "The main ingredient.", role_tags: ["base"] },
    { canonical_name: "sunflower oil", rank: 2, percent: 16.17, percent_type: "estimated", processing_tag: "processed", general_explanation: "A refined oil.", product_context: "Adds fat and texture.", significance_note: null, role_tags: ["fat", "texture_agent"] },
    { canonical_name: "potassium sorbate", percent: null, processing_tag: "artificial", general_explanation: "A preservative.", product_context: "Extends shelf life.", role_tags: ["preservative"] },
  ],
};

describe("adaptExplain", () => {
  const a = adaptExplain(sample);

  it("carries the summary + source identity", () => {
    expect(a.product_summary).toContain("hummus");
    expect(a.source).toMatchObject({ variantId: "v1", displayName: "Hummus Classic 240 g", category: "Classic hummus" });
  });

  it("maps a stated ingredient's full field set, preferring localized_name", () => {
    expect(a.ingredients[0]).toEqual({
      name: "chickpeas", // localized_name wins over canonical "garbanzos"
      origin: "natural", // from legacy processing_tag "natural"
      processed: "unknown", // legacy "natural" can't establish the processed axis
      tag: "Natural", // derived
      role: "Base",
      what_it_is: "Chickpeas are a legume.",
      why_its_here: "The base of this hummus.",
      percentage: "59%",
      percentage_note: "The main ingredient.",
    });
  });

  it("falls back to canonical_name when localized_name is absent", () => {
    // The 2nd sample ingredient has no localized_name.
    expect(a.ingredients[1].name).toBe("sunflower oil");
  });

  it("folds percent_note (e.g. the >100% caption) into the note", () => {
    const [out] = adaptExplain({
      ingredients: [
        { canonical_name: "pork", localized_name: "pork", percent: 136.7, percent_type: "stated", processing_tag: "processed", significance_note: "The main ingredient.", percent_note: "This can exceed 100% because weight is lost during processing." },
      ],
    }).ingredients;
    expect(out.percentage).toBe("136.7%");
    expect(out.percentage_note).toBe("The main ingredient. This can exceed 100% because weight is lost during processing.");
  });

  it("maps the nutrition panel into rows per 100g", () => {
    expect(a.nutrition?.per).toBe("100g");
    expect(a.nutrition?.nutrients.map((n) => [n.name, n.per_100g])).toEqual([
      ["Energy", "300"], ["Fat", "24"], ["Saturates", "2.5"], ["Carbohydrate", "12"],
      ["Sugars", "1"], ["Fibre", "5"], ["Protein", "7"], ["Salt", "1.1"],
    ]);
    expect(a.nutrition?.nutrients.find((n) => n.name === "Energy")).toEqual({ name: "Energy", unit: "kcal", per_100g: "300", per_serving: null });
    expect(a.nutrition?.nutrients.find((n) => n.name === "Salt")).toMatchObject({ per_100g: "1.1", unit: "g" });
  });
});

describe("estimated amounts", () => {
  it("drops the comment along with the figure", () => {
    const [out] = adaptExplain({
      ingredients: [{ canonical_name: "salt", percent: 0, percent_type: "estimated", significance_note: "A tiny amount." }],
    }).ingredients;
    expect([out.percentage, out.percentage_note]).toEqual([null, null]);
  });
});

describe("adaptAxes (two independent axes, with legacy fallback)", () => {
  const axes = (i: Partial<Parameters<typeof adaptAxes>[0]>) => adaptAxes({ canonical_name: "x", ...i });

  it("passes the new two fields straight through (olive oil = natural + processed)", () =>
    expect(axes({ origin_class: "natural", processed_class: "yes" })).toEqual({ origin: "natural", processed: "yes" }));
  it("new fields override a stale legacy processing_tag", () =>
    expect(axes({ origin_class: "artificial", processed_class: "yes", processing_tag: "natural" })).toEqual({ origin: "artificial", processed: "yes" }));
  it("legacy natural → origin natural, processed unknown (the old field can't tell)", () =>
    expect(axes({ processing_tag: "natural" })).toEqual({ origin: "natural", processed: "unknown" }));
  it("legacy processed → origin unknown, processed yes", () =>
    expect(axes({ processing_tag: "processed" })).toEqual({ origin: "unknown", processed: "yes" }));
  it("legacy artificial → origin artificial, processed yes", () =>
    expect(axes({ processing_tag: "artificial" })).toEqual({ origin: "artificial", processed: "yes" }));
  it("nothing at all → unknown / unknown", () =>
    expect(axes({})).toEqual({ origin: "unknown", processed: "unknown" }));
});

describe("adaptPercent", () => {
  it("stated → N%", () => expect(adaptPercent({ canonical_name: "x", percent: 59, percent_type: "stated" })).toBe("59%"));
  it("an estimate is not a label figure → null", () =>
    expect(adaptPercent({ canonical_name: "x", percent: 16.17, percent_type: "estimated" })).toBeNull());
  it("null percent → null", () => expect(adaptPercent({ canonical_name: "x", percent: null })).toBeNull());
  it("missing percent → null", () => expect(adaptPercent({ canonical_name: "x" })).toBeNull());
});

describe("adaptRole", () => {
  it("single tag → title case", () => expect(adaptRole(["base"])).toBe("Base"));
  it("underscores become spaces, joined with /", () => expect(adaptRole(["fat", "texture_agent"])).toBe("Fat / Texture agent"));
  it("empty → empty string", () => expect(adaptRole([])).toBe(""));
  it("missing → empty string", () => expect(adaptRole(undefined)).toBe(""));
});

describe("adaptNutrition", () => {
  it("returns undefined with no panel", () => expect(adaptNutrition(null)).toBeUndefined());
  it("returns undefined when the panel has no recognised nutrients", () => expect(adaptNutrition({ amount_basis: "100g" })).toBeUndefined());
  it("uses the serving column when amount_basis is serving", () => {
    const n = adaptNutrition({ amount_basis: "serving", energy_kcal: 90 });
    expect(n?.per).toBe("serving");
    expect(n?.nutrients[0]).toEqual({ name: "Energy", unit: "kcal", per_100g: null, per_serving: "90" });
  });
});

describe("sections", () => {
  it("says what a percentage inside a section is a share of", () => {
    const { ingredients } = adaptExplain({
      ingredients: [
        { profile_item_id: "s", canonical_name: "salsa de fresa", localized_name: "strawberry sauce", percent: 13, percent_type: "stated", percent_basis: "product" },
        { profile_item_id: "f", component_of_item_id: "s", canonical_name: "strawberries", percent: 32.8, percent_type: "stated", percent_basis: "parent" },
        { canonical_name: "cheese", percent: 17.5, percent_type: "stated", percent_basis: "parent" },
      ],
    });
    expect(ingredients.map((i) => i.percentage)).toEqual(["13%", "32.8% of strawberry sauce", "17.5% of the ingredient above"]);
  });
});

describe("calculated share of the whole product", () => {
  const note = (i: Partial<EngineIngredient>) =>
    adaptExplain({ ingredients: [{ canonical_name: "strawberries", percent: 32.8, percent_type: "stated", percent_basis: "parent", percent_of_product: 4.26, ...i }] })
      .ingredients[0].percentage_note;

  it("is added to the note and says it is calculated", () =>
    expect(note({ significance_note: "A small part." })).toBe(
      "Calculated, not printed on the label: 4.26% of the whole product. A small part.",
    ));
  it("is left out when the engine can't work it out", () => expect(note({ percent_of_product: null })).toBeNull());
  it("is left out when the printed figure is already a share of the product", () =>
    expect(note({ percent_basis: "product", percent_of_product: 32.8 })).toBeNull());
  it("is left out for an estimate", () => expect(note({ percent_type: "estimated" })).toBeNull());
});

describe("prepared figures", () => {
  it("are never shown as the product's own nutrition", () =>
    expect(adaptNutrition({ amount_basis: "100g", preparation: "prepared", energy_kcal: 90 })).toBeUndefined());
});
