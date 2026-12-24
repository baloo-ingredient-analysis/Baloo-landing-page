import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyseViaEngine } from "./index";

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("analyseViaEngine", () => {
  beforeEach(() => {
    vi.stubEnv("BALOO_RECOGNITION_ANON_KEY", "anon");
    vi.stubEnv("BALOO_RECOGNITION_KEY", "key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses one deadline for find and explain, so the fallback keeps its time", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ status: "found", variant_id: "v1" }))
      .mockResolvedValueOnce(json({ variant_id: "v1", ingredients: [{ canonical_name: "salt" }] }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await analyseViaEngine({ barcode: "123" });

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].signal).toBe(fetchMock.mock.calls[1][1].signal);
  });

  it("returns a typed error when explain times out", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json({ status: "found", variant_id: "v1" }))
        .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError")),
    );
    expect(await analyseViaEngine({ barcode: "123" })).toEqual({ ok: false, reason: "error" });
  });

  it("treats half-written explanations as a miss", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(json({ status: "found", variant_id: "v1" }))
        .mockResolvedValueOnce(json({ pending_explanations: true, ingredients: [{ canonical_name: "salt" }] })),
    );
    expect(await analyseViaEngine({ barcode: "123" })).toEqual({ ok: false, reason: "error" });
  });

  it("retries once when the engine says it is temporarily unavailable, and only then", async () => {
    const down = (code?: string) => new Response(JSON.stringify({ error: "x", code }), { status: 503 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(down("temporarily_unavailable"))
      .mockResolvedValueOnce(json({ status: "not_found" }))
      .mockResolvedValueOnce(down());
    vi.stubGlobal("fetch", fetchMock);
    expect(await analyseViaEngine({ barcode: "123" })).toEqual({ ok: false, reason: "not_found" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await analyseViaEngine({ barcode: "123" })).toEqual({ ok: false, reason: "error" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
