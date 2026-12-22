import { describe, expect, it } from "vitest";
import { cleanText, isUuid } from "./validate";

describe("isUuid", () => {
  it("accepts a uuid and nothing else", () => {
    expect(isUuid("3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toBe(true);
    for (const v of ["", "abc", "3f2504e0-4f89-41d3-9a0c-0305e82c3301x", null, undefined, 5, {}])
      expect(isUuid(v)).toBe(false);
  });
});

describe("cleanText", () => {
  it("trims, caps, and turns empty or non-text into null", () => {
    expect(cleanText("  hi  ", 10)).toBe("hi");
    expect(cleanText("abcdef", 3)).toBe("abc");
    expect(cleanText("   ", 10)).toBeNull();
    expect(cleanText({ a: 1 }, 10)).toBeNull();
  });
});
