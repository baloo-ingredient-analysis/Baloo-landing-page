import { afterEach, expect, it, vi } from "vitest";
import { lookupOffProduct } from "./openfoodfacts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("tells a product Open Food Facts doesn't have from one it didn't answer for", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const reply = (status: number, body: unknown = {}) =>
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));

  reply(404);
  expect(await lookupOffProduct("8480000047403")).toEqual({ product: null, answered: true });
  reply(200, { status: 0 });
  expect(await lookupOffProduct("8480000047403")).toEqual({ product: null, answered: true });
  reply(429);
  expect(await lookupOffProduct("8480000047403")).toEqual({ product: null, answered: false });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("network")));
  expect(await lookupOffProduct("8480000047403")).toEqual({ product: null, answered: false });
});
