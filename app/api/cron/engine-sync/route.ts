import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { db } from "@/lib/db";
import { importEngineProducts, pullEngineChanges } from "@/lib/engineSync";
import { engineSyncEnabled } from "@/lib/recognition";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const digest = (s: string) => createHash("sha256").update(s).digest();

// Daily job (vercel.json): bring products from the shared catalogue into ours. Vercel sends
// `Authorization: Bearer $CRON_SECRET`. Closed without that secret, and does nothing until ENGINE_SYNC=1.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const sent = req.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(sent), digest(`Bearer ${secret}`))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const dbi = db();
  if (!engineSyncEnabled() || !dbi) return NextResponse.json({ ok: true, disabled: true });

  const started = Date.now();
  try {
    const pulled = await pullEngineChanges(dbi, { signal: AbortSignal.timeout(15_000) });
    // Import even if the pull failed: earlier runs may have left products queued.
    const imported = await importEngineProducts(dbi, {
      limit: 40,
      budgetMs: 50_000 - (Date.now() - started),
    });
    return NextResponse.json({ ok: pulled.ok, pulled, imported }, { status: pulled.ok ? 200 : 502 });
  } catch (err) {
    console.error("engine sync failed:", err);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
