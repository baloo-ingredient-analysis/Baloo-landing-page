import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  mapMercadonaProduct,
  cleanMercadonaIngredients,
  leafCategoryIds,
  listItemsFromCategory,
} from "./mercadona";

// A REAL Mercadona product payload, saved from the live API (Mayonesa Hacendado, product 13406).
const fixture = JSON.parse(
  readFileSync(new URL("./__fixtures__/mercadona-product.json", import.meta.url), "utf8"),
);

describe("mapMercadonaProduct", () => {
  const p = mapMercadonaProduct(fixture);

  it("maps clean identity from a real product", () => {
    expect(p).not.toBeNull();
    expect(p!.ean).toBe("8402001043550");
    expect(p!.brand).toBe("Hacendado");
    expect(p!.name).toBe("Mayonesa Hacendado");
    expect(p!.countries).toEqual(["spain"]); // Spain-only → passes the ES/UK gate
    expect(p!.imageUrl).toMatch(/^https?:\/\//);
  });

  it("parses the label-order ingredient list", () => {
    expect(p!.ingredients.length).toBeGreaterThanOrEqual(8);
    expect(p!.ingredients[0].name).toContain("Aceites vegetales refinados");
    expect(p!.ingredients[0].name).toContain("soja"); // an allergen, printed in brackets // first = most by quantity
    const names = p!.ingredients.map((i) => i.name);
    expect(names).toContain("agua");
    expect(names).toContain("sal");
  });

  it("returns null when identity is missing", () => {
    expect(mapMercadonaProduct(null)).toBeNull();
    expect(mapMercadonaProduct({ display_name: "No EAN" })).toBeNull();
    expect(mapMercadonaProduct({ ean: "123" })).toBeNull(); // too short / no name
  });
});

describe("cleanMercadonaIngredients", () => {
  it("strips HTML and a leading 'Ingredientes:' label", () => {
    expect(cleanMercadonaIngredients("<p>Ingredientes: Agua, sal.</p>")).toBe("Agua, sal.");
    expect(cleanMercadonaIngredients("<p>Aceite de oliva</p>")).toBe("Aceite de oliva");
    expect(cleanMercadonaIngredients(null)).toBe("");
    expect(cleanMercadonaIngredients(undefined)).toBe("");
  });
});

describe("category parsers", () => {
  it("collects only LEAF category ids from the tree", () => {
    const tree = {
      results: [
        {
          id: 1,
          name: "top",
          categories: [
            { id: 11, name: "leaf-a" },
            { id: 12, name: "branch", categories: [{ id: 121, name: "leaf-c" }] },
          ],
        },
      ],
    };
    expect(leafCategoryIds(tree)).toEqual([11, 121]);
    expect(leafCategoryIds(null)).toEqual([]);
  });

  it("flattens products from both nested and flat category payloads", () => {
    const payload = {
      categories: [{ products: [{ id: 5, display_name: "Mayonesa Hacendado" }, { id: 6, display_name: "Ketchup" }] }],
      products: [{ id: 7, display_name: "Flat item" }],
    };
    expect(listItemsFromCategory(payload)).toEqual([
      { id: 5, name: "Mayonesa Hacendado" },
      { id: 6, name: "Ketchup" },
      { id: 7, name: "Flat item" },
    ]);
    expect(listItemsFromCategory(null)).toEqual([]);
  });
});
