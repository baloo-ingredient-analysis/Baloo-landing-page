import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { searchProducts } from "@/lib/db/queries/products";
import { checkLimit, clientIp, tooMany } from "@/lib/ratelimit";
import { MAX_TEXT } from "@/lib/validate";

// Product picker search for the list editor (Order G4). Public read; empty when unconfigured.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  if (q.length > MAX_TEXT.searchQuery) return NextResponse.json({ products: [] });
  const rl = await checkLimit("search", clientIp(req));
  if (!rl.ok) return tooMany(rl.reset);
  const dbi = db();
  if (!dbi || q.trim().length < 2) return NextResponse.json({ products: [] });
  const rows = await searchProducts(dbi, q, 10);
  return NextResponse.json({
    products: rows.map((p) => ({ id: p.id, name: p.name, brand: p.brand, slug: p.slug })),
  });
}
