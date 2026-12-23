// The one Upstash client, shared by the cache, the rate limiter and the scan board.
// Optional infra: null when the env vars are absent, and quick to give up when the database is
// unreachable. The SDK retries 5 times by default (~4.5s per call), and a search makes three calls in a
// row, so a deleted database used to add ~14s to every search. Callers already treat an error as a miss.

import { Redis } from "@upstash/redis";

const REQUEST_TIMEOUT_MS = 1_000;

let redis: Redis | null = null;

export function redisClient(): Redis | null {
  if (redis) return redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  redis = new Redis({
    url,
    token,
    retry: { retries: 1, backoff: () => 100 },
    signal: () => AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return redis;
}
