import { NextResponse } from "next/server";
import { checkLimit, clientIp, tooMany } from "@/lib/ratelimit";

// Email capture. POSTs the address to Loops if LOOPS_API_KEY is set; otherwise drops it
// with a warning and still returns success so the UI flow ("You're on the list.") never blocks.
export async function POST(req: Request) {
  const rl = await checkLimit("subscribe", clientIp(req));
  if (!rl.ok) return tooMany(rl.reset);

  let email: unknown;
  try {
    ({ email } = await req.json());
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  if (typeof email !== "string" || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }

  const apiKey = process.env.LOOPS_API_KEY;
  if (!apiKey) {
    // Never log the address itself: logs are not a place for personal data.
    console.warn("[subscribe] LOOPS_API_KEY is not set; the address was NOT stored");
    return NextResponse.json({ ok: true });
  }

  try {
    const res = await fetch("https://app.loops.so/api/v1/contacts/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, source: "baloo.life", subscribed: true }),
    });
    if (!res.ok) {
      console.error("Loops error:", res.status, await res.text());
    }
  } catch (err) {
    console.error("subscribe route error:", err);
  }

  // Always succeed from the user's perspective.
  return NextResponse.json({ ok: true });
}
