import { describe, it, expect } from "vitest";
import { cleanProductName, truncateName } from "./productName";

describe("cleanProductName", () => {
  it("strips a baked-in brand + size tail", () => {
    expect(cleanProductName("Nutella – Ferrero – 400.0 g")).toBe("Nutella");
  });

  it("strips a trailing size token", () => {
    expect(cleanProductName("Oreo Strawberry 133 g")).toBe("Oreo Strawberry");
    expect(cleanProductName("Agua 1,5 L")).toBe("Agua");
    expect(cleanProductName("Coca-Cola 330ml")).toBe("Coca-Cola");
  });

  it("strips a trailing brand when known", () => {
    expect(cleanProductName("Doritos Tangy Cheese – Doritos", "Doritos")).toBe("Doritos Tangy Cheese");
  });

  it("leaves clean names and hyphenated names alone", () => {
    expect(cleanProductName("Caldo de pollo")).toBe("Caldo de pollo");
    expect(cleanProductName("Nando's Marinade Medium")).toBe("Nando's Marinade Medium");
    expect(cleanProductName("Coca-Cola")).toBe("Coca-Cola"); // internal hyphen, no spaced dash
  });

  it("never returns empty for a non-empty input", () => {
    expect(cleanProductName("500 g")).toBe("500 g"); // would strip to empty → keep original
    expect(cleanProductName("  ")).toBe("");
  });
});

describe("truncateName", () => {
  it("returns short names unchanged", () => {
    expect(truncateName("Caldo de pollo", 34)).toBe("Caldo de pollo");
  });

  it("truncates long names on a word boundary", () => {
    const out = truncateName("The Curators Smoky Bacon Pork Puffs Sharing Bag", 34);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(35);
    expect(out).not.toMatch(/\s…$/); // no dangling space before the ellipsis
    expect(out.slice(0, -1).trim().split(" ").every(Boolean)).toBe(true); // whole words only
  });

  it("falls back to a hard cut when the first word is longer than max", () => {
    expect(truncateName("Supercalifragilisticexpialidocious", 10)).toBe("Supercalif…");
  });
});
