import { describe, expect, it } from "vitest";
import { isValidGtin, submissionProblem } from "./submission";

const ok = { barcode: "8480000047403", brand: "B", name: "N", ingredients_text: "Agua, sal" };

describe("submissionProblem", () => {
  it("accepts a complete product", () => expect(submissionProblem(ok)).toBeNull());
  it("checks the barcode's check digit", () => {
    expect(isValidGtin("8480000047403")).toBe(true);
    expect(isValidGtin("8480000047404")).toBe(false);
    expect(isValidGtin("96385074")).toBe(true); // EAN-8
    expect(isValidGtin("123")).toBe(false);
  });
  it("refuses codes a shop prints for itself", () =>
    expect(submissionProblem({ ...ok, barcode: "2000000000008" })).toBe("in-store barcode"));
  it("refuses a product without its ingredient list, brand or name", () => {
    expect(submissionProblem({ ...ok, ingredients_text: " " })).toBe("missing ingredients_text");
    expect(submissionProblem({ ...ok, brand: undefined })).toBe("missing brand");
    expect(submissionProblem({ ...ok, name: "" })).toBe("missing name");
  });
  it("wants size value and unit together", () =>
    expect(submissionProblem({ ...ok, size_value: 500 })).toBe("size needs value and unit"));
});
