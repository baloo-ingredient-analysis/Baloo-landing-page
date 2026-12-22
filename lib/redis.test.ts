import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

// Redis is optional infra: when the database is gone, callers must give up quickly. With the SDK's
// default of 5 retries every call took ~4.5s, which made production search take ~14s.
let server: Server | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function timedGet(url: string) {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", url);
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "x");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { cacheGetJson } = await import("./cache");
  const start = Date.now();
  const value = await cacheGetJson("k");
  return { value, ms: Date.now() - start };
}

async function listen(handler: Parameters<typeof createServer>[1]) {
  server = createServer(handler!);
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("redisClient", () => {
  it("is null without env vars", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const { redisClient } = await import("./redis");
    expect(redisClient()).toBeNull();
  });

  it("gives up quickly when the connection is refused", async () => {
    const url = await listen(() => {});
    await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    const { value, ms } = await timedGet(url);
    expect(value).toBeNull();
    expect(ms).toBeLessThan(1000);
  });

  it("gives up when the host accepts but never answers", async () => {
    const { value, ms } = await timedGet(await listen(() => {}));
    expect(value).toBeNull();
    expect(ms).toBeLessThan(2500);
  });

  it("still returns stored values from a healthy host", async () => {
    const url = await listen((req, res) => {
      // Like the real service: base64 only when the client asks for it.
      const encoded = req.headers["upstash-encoding"] === "base64";
      const reply = { result: encoded ? Buffer.from('["a"]').toString("base64") : '["a"]' };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url?.endsWith("/pipeline") ? [reply] : reply)); // the SDK auto-batches
    });
    expect((await timedGet(url)).value).toEqual(["a"]);
  });
});
