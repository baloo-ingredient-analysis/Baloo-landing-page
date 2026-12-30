import { describe, expect, it } from "vitest";
import { sameLabel } from "./labelMatch";

describe("sameLabel", () => {
  it("accepts the same label written a little differently", () => {
    expect(
      sameLabel(
        ["Tomatoes (90%)", "Onions", "β-carotene", "Emulsifier: Soya Lecithin", "Colour (Caramel)", "Salt 0.5%"],
        ["Tomato", "Onion", "β-Carotene", "Soya Lecithin", "Caramel Colour", "Salt"],
      ),
    ).toBe(true);
  });

  it.each([
    [["Tomatoes", "Cream (milk)", "Wheat flour"], ["Tomatoes", "Water"]],
    [["Tomatoes", "Water", "Milk"], ["Tomatoes", "Water"]], // one more
    [["Tomatoes", "Water"], ["Tomatoes", "Water", "Milk"]], // one fewer
    [["Cheese (milk)"], ["Cheese"]],
    [["Water", "E471"], ["Water", "E472e"]],
    [["Water", "E 471"], ["Water", "E 472"]],
    [["Refined olive oil", "Virgin olive oil"], ["Virgin olive oil", "Refined olive oil"]], // other order
    [["Νερό", "Salt"], ["Salt"]], // another alphabet
    [["Water", "Vitamin B6"], ["Water", "Vitamin B12"]],
    [["Tomates", "Agua"], ["Tomatoes", "Water"]], // another language: unknown, so not the same
    [[], []],
  ])("refuses %j against %j", (a, b) => expect(sameLabel(a, b)).toBe(false));
});
