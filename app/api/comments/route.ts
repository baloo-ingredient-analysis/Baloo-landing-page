import { NextResponse } from "next/server";
import { requireUser, requireVerifiedUser, getSessionUser } from "@/lib/auth";
import { checkLimit, tooMany } from "@/lib/ratelimit";
import { db } from "@/lib/db";
import {
  addComment,
  canSeeTarget,
  type CommentTarget,
  deleteOwnComment,
  getThread,
  type ThreadSort,
} from "@/lib/db/queries/comments";
import { recordActivity } from "@/lib/db/queries/activity";
import { isUuid } from "@/lib/validate";

// A comment thread targets a product OR a list. Exactly one id; product wins if both are somehow sent.
function targetFrom(src: { productId?: string | null; listId?: string | null }): CommentTarget | null {
  if (src.productId) return { productId: src.productId };
  if (src.listId) return { listId: src.listId };
  return null;
}

// Product/list discussion (Order G8a; L-community). Reads are public; posting requires a real account.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const target = targetFrom({
    productId: url.searchParams.get("productId"),
    listId: url.searchParams.get("listId"),
  });
  const sort: ThreadSort = url.searchParams.get("sort") === "newest" ? "newest" : "top";
  if (!target) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const dbi = db();
  if (!dbi) return NextResponse.json({ comments: [] });

  const viewer = await getSessionUser();
  if (!(await canSeeTarget(dbi, target, viewer?.id ?? null))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const thread = await getThread(dbi, target, { sort, viewerId: viewer?.id ?? null });
  return NextResponse.json({ comments: thread });
}

export async function POST(req: Request) {
  const gate = await requireVerifiedUser();
  if ("error" in gate) return gate.error;
  const rl = await checkLimit("comment", gate.user.id); // S4: comments/minute
  if (!rl.ok) return tooMany(rl.reset);
  const dbi = db();
  if (!dbi) return NextResponse.json({ error: "db_not_configured" }, { status: 503 });

  let body: { productId?: string; listId?: string; body?: string; parentId?: string | null };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const target = targetFrom(body);
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (!target || text.length < 1 || text.length > 1000) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  if (!(await canSeeTarget(dbi, target, gate.user.id))) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const res = await addComment(dbi, {
    userId: gate.user.id,
    target,
    body: text,
    parentId: body.parentId ?? null,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });

  await recordActivity(dbi, {
    actorId: gate.user.id,
    verb: "commented",
    objectType: "productId" in target ? "product" : "list",
    objectId: "productId" in target ? target.productId : target.listId,
  });
  return NextResponse.json({ id: res.id });
}

// Author self-delete (Order G9): soft-hide, ownership enforced in the query.
export async function DELETE(req: Request) {
  const gate = await requireUser();
  if ("error" in gate) return gate.error;
  const dbi = db();
  if (!dbi) return NextResponse.json({ error: "db_not_configured" }, { status: 503 });

  const id = new URL(req.url).searchParams.get("id");
  if (!isUuid(id)) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const ok = await deleteOwnComment(dbi, id, gate.user.id);
  if (!ok) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ ok: true });
}
