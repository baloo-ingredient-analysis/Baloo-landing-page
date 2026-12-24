// Checks on a product before it goes to the shared catalogue. The engine validates too; checking here
// keeps a bad row out of a batch, because nothing submitted can be deleted through the API.

import type { EngineSubmission } from "./types";

/** EAN-8, UPC-A, EAN-13 or GTIN-14 with a correct check digit. */
export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((t, d, i) => t + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** What is wrong with a submission, or null when it can be sent. */
export function submissionProblem(p: Partial<EngineSubmission>): string | null {
  const text = (v: unknown) => typeof v === "string" && v.trim() !== "";
  if (typeof p.barcode !== "string" || !isValidGtin(p.barcode)) return "invalid barcode";
  // Codes a shop prints for itself (weighed goods) mean different products in different shops.
  if (p.barcode.length >= 12 && /^(2|02|04)/.test(p.barcode)) return "in-store barcode";
  if (!text(p.brand)) return "missing brand";
  if (!text(p.name)) return "missing name";
  if (!text(p.ingredients_text)) return "missing ingredients_text";
  if ((p.size_value === undefined) !== (p.size_unit === undefined)) return "size needs value and unit";
  if (p.nutrition && !["100g", "100ml", "serving"].includes(p.nutrition.per)) return "nutrition needs per";
  return null;
}
