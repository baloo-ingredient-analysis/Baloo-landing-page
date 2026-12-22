import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signExtraction, verifyExtraction, type SignedExtraction } from "./extractionToken";

const label: SignedExtraction = {
  key: "abc",
  url: "https://www.ocado.com/p/1",
  imageUrl: null,
  product_name: "Oat Drink",
  retailer: "Ocado",
  ingredients_list: ["Water", "Oats"],
  percentages: [{ ingredient: "Oats", percentage: "10%" }],
  nutrition: {
    serving_size: null,
    per: "100g",
    nutrients: [{ name: "Fat", per_100g: "1.5", per_serving: null, unit: "g" }],
  },
};
const NOW = 1_800_000_000_000;

beforeEach(() => vi.stubEnv("ANTHROPIC_API_KEY", "test-secret"));
afterEach(() => vi.unstubAllEnvs());

describe("extraction token", () => {
  it("survives the trip through the browser", () => {
    const token = signExtraction(label, NOW)!;
    const back = JSON.parse(JSON.stringify(label)) as SignedExtraction;
    expect(verifyExtraction(back, token, NOW + 5_000)).toBe(true);
    // A missing photo is dropped by JSON; it still has to match the null we signed.
    expect(verifyExtraction({ ...back, imageUrl: undefined }, token, NOW)).toBe(true);
  });

  it("rejects a body that was changed after signing", () => {
    const token = signExtraction(label, NOW)!;
    const changes: Partial<SignedExtraction>[] = [
      { product_name: "Something else" },
      { ingredients_list: ["Water"] },
      { key: "another-product" },
      { url: "https://evil.test" },
      { imageUrl: "https://evil.test/x.png" },
      { nutrition: { ...label.nutrition, per: "serving" } },
    ];
    for (const c of changes) expect(verifyExtraction({ ...label, ...c }, token, NOW)).toBe(false);
  });

  it("rejects expired, future, malformed and foreign tokens", () => {
    const token = signExtraction(label, NOW)!;
    expect(verifyExtraction(label, token, NOW + 61 * 60_000)).toBe(false);
    expect(verifyExtraction(label, token, NOW - 5 * 60_000)).toBe(false);
    for (const t of ["", "x", `${NOW}.zz`, `${token}00`]) expect(verifyExtraction(label, t, NOW)).toBe(false);
    vi.stubEnv("ANTHROPIC_API_KEY", "other-secret");
    expect(verifyExtraction(label, token, NOW)).toBe(false);
  });

  it("never verifies when there is no secret", () => {
    const token = signExtraction(label, NOW)!;
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(signExtraction(label, NOW)).toBeNull();
    expect(verifyExtraction(label, token, NOW)).toBe(false);
  });
});
