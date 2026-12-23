import { createHash } from "crypto";
import { NextResponse } from "next/server";
import { generateText } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { nutritionSchema } from "@/lib/schema";
import { getProfile } from "@/lib/profile";
import { computeNutrition, pickHighlights, fallbackContextSentence } from "@/lib/nutrition";
import { nutritionContextPrompt } from "@/lib/prompts";
import { cacheGetText, cacheSetText } from "@/lib/cache";
import { MODEL } from "@/lib/config";
import { checkLimit, clientIp, tooMany } from "@/lib/ratelimit";

export const maxDuration = 30;

// Order B3: the one neutral context line under the Nutrition tab. The percentages are
// recomputed HERE from the raw panel (never trusted from the client, never computed by the
// model); Claude only phrases the code-supplied numbers. One model call per product×profile,
// cached in Upstash for 7 days; without a key (or on any failure) a deterministic template
// sentence is returned instead, so the tab never blocks.
export async function POST(req: Request) {
  // S1: cap per IP — a cache miss here is a Claude call. Fail-open without Upstash.
  const rl = await checkLimit("nutritionContext", clientIp(req));
  if (!rl.ok) return tooMany(rl.reset);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const { product_name, serving_size, nutrition, profile_id } = (body ?? {}) as {
    product_name?: unknown;
    serving_size?: unknown;
    nutrition?: unknown;
    profile_id?: unknown;
  };

  const parsedNutrition = nutritionSchema.safeParse(nutrition);
  if (typeof product_name !== "string" || !product_name || !parsedNutrition.success) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const profile = getProfile(typeof profile_id === "string" ? profile_id : undefined);
  const computation = computeNutrition(parsedNutrition.data, profile);
  const highlights = pickHighlights(computation);
  if (highlights.length === 0) {
    return NextResponse.json({ context: "" });
  }

  const facts = {
    product_name: product_name.slice(0, 200),
    serving_size:
      (typeof serving_size === "string" ? serving_size : parsedNutrition.data.serving_size)?.slice(0, 100) ??
      null,
    basis: computation.basis,
    profileLabel: profile.label,
    highlights,
  };

  // Keyed by the facts themselves, not by an id the client sends: the same facts share one sentence,
  // and nobody can plant a sentence under another product's key.
  const cacheKey = `ctx:${createHash("sha256").update(JSON.stringify(facts)).digest("hex")}`;
  const cached = await cacheGetText(cacheKey);
  if (cached) return NextResponse.json({ context: cached, cached: true });

  let context: string;
  if (!process.env.ANTHROPIC_API_KEY) {
    context = fallbackContextSentence(facts);
  } else {
    try {
      const { text } = await generateText({
        model: anthropic(MODEL),
        prompt: nutritionContextPrompt(facts),
        maxTokens: 300, // one short sentence
      });
      context = text.trim() || fallbackContextSentence(facts);
    } catch (err) {
      console.error("nutrition-context error (falling back):", err);
      context = fallbackContextSentence(facts);
    }
  }

  if (context) await cacheSetText(cacheKey, context);
  return NextResponse.json({ context });
}
