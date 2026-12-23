import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../index";
import type { Product } from "../schema";
import { createTestDb } from "../testDb";
import { addComment, canSeeComment, canSeeTarget, getCommentForExplain, getThread, hideComment } from "./comments";
import { addListItem, createList, getListById, getListBySlug, getListForViewer, reorderListItems } from "./lists";
import { getProductById, upsertProductByCanonicalKey } from "./products";
import { createReport, isListTakenDown, liftListTakedown, resolveReportsForTarget } from "./reports";
import { searchAll } from "./search";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

let pg: PGlite;
let dbi: Db;
let seq = 0;

const product = (over: Partial<Parameters<typeof upsertProductByCanonicalKey>[1]> = {}): Promise<Product> => {
  const n = ++seq;
  return upsertProductByCanonicalKey(dbi, { canonicalKey: `k${n}`, slug: `p-${n}`, name: `Product ${n}`, ...over });
};
const list = (isPublic: boolean) =>
  createList(dbi, { ownerId: OWNER, title: "List", slug: `list-${++seq}`, isPublic });

beforeAll(async () => {
  delete process.env.OPENAI_API_KEY; // keep createList from calling the embeddings provider
  ({ pg, dbi } = await createTestDb());
  await pg.exec(`
    insert into auth.users values ('${OWNER}'), ('${OTHER}');
    insert into profiles (id, handle, display_name) values
      ('${OWNER}', 'owner', 'Owner'), ('${OTHER}', 'other', 'Other');
  `);
}, 120_000);

describe("products", () => {
  it("a later scan that knows less doesn't erase what we had", async () => {
    const key = { canonicalKey: "oat", slug: "oat" };
    await product({ ...key, name: "Oat", brand: "Oatly", barcode: "123", countries: ["spain"], imageUrl: "https://x/1.jpg" });
    const after = await product({ ...key, name: "Oat Drink", retailer: "Ocado" });
    expect(after).toMatchObject({
      name: "Oat Drink", brand: "Oatly", barcode: "123", countries: ["spain"], retailer: "Ocado", imageUrl: "https://x/1.jpg",
    });
  });

  it("never returns the embedding, and treats a malformed id as not found", async () => {
    const p = await product();
    expect(p).not.toHaveProperty("embedding");
    expect(await getProductById(dbi, p.id)).not.toHaveProperty("embedding");
    expect(await getProductById(dbi, "nope")).toBeNull();
  });
});

describe("lists", () => {
  it("stores a new order in one go", async () => {
    const l = await list(true);
    const ps = [await product(), await product(), await product()];
    for (const p of ps) await addListItem(dbi, l.id, p.id);
    await reorderListItems(dbi, l.id, [ps[2].id, ps[0].id, ps[1].id]);
    const back = await getListBySlug(dbi, l.slug);
    expect(back!.items.map((i) => i.productId)).toEqual([ps[2].id, ps[0].id, ps[1].id]);
    expect(back!.items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(back!.items[0].product).not.toHaveProperty("embedding");
    await reorderListItems(dbi, l.id, []); // nothing to do, no error
  });

  it("a private list exists only for its owner", async () => {
    const l = await list(false);
    expect((await getListForViewer(dbi, l.id, OWNER))?.id).toBe(l.id);
    expect(await getListForViewer(dbi, l.id, OTHER)).toBeNull();
    expect(await getListForViewer(dbi, l.id, null)).toBeNull();
    expect(await getListById(dbi, "nope")).toBeNull();
  });

  it("a takedown stands until a moderator lifts it", async () => {
    const l = await list(true);
    expect(await isListTakenDown(dbi, l.id)).toBe(false);
    await createReport(dbi, { reporterId: OTHER, targetType: "list", targetId: l.id, reason: "spam" });
    expect(await isListTakenDown(dbi, l.id)).toBe(false); // a report alone decides nothing
    await resolveReportsForTarget(dbi, "list", l.id, "actioned");
    expect(await isListTakenDown(dbi, l.id)).toBe(true);
    await liftListTakedown(dbi, l.id);
    expect(await isListTakenDown(dbi, l.id)).toBe(false);
  });
});

describe("comments", () => {
  const post = async (target: Parameters<typeof addComment>[1]["target"], userId = OWNER, parentId?: string) => {
    const r = await addComment(dbi, { userId, target, body: "hello", parentId });
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };

  it("a private list's thread is invisible to everyone else", async () => {
    const target = { listId: (await list(false)).id };
    const id = await post(target);
    expect(await canSeeTarget(dbi, target, OWNER)).toBe(true);
    expect(await canSeeTarget(dbi, target, OTHER)).toBe(false);
    expect(await canSeeComment(dbi, id, OWNER)).toBe(true);
    expect(await canSeeComment(dbi, id, OTHER)).toBe(false);
  });

  it("hidden comments can't be voted on or explained", async () => {
    const id = await post({ productId: (await product()).id });
    expect(await getCommentForExplain(dbi, id)).not.toBeNull();
    await hideComment(dbi, id, "moderator");
    expect(await canSeeComment(dbi, id, OWNER)).toBe(false);
    expect(await getCommentForExplain(dbi, id)).toBeNull();
    expect(await canSeeComment(dbi, "nope", OWNER)).toBe(false);
  });

  it("deleting an account keeps the replies other people wrote", async () => {
    const target = { productId: (await product()).id };
    const parent = await post(target, OTHER);
    await post(target, OWNER, parent);
    await pg.exec(`update comments set user_id = null where id = '${parent}'`);
    const thread = await getThread(dbi, target, { sort: "newest" });
    expect(thread).toHaveLength(1);
    expect(thread[0]).toMatchObject({ hidden: true, body: "", author: { handle: "" } });
    expect(thread[0].replies.map((r) => r.author.handle)).toEqual(["owner"]);
  });
});

describe("search", () => {
  it("treats % and _ as text, not wildcards", async () => {
    await product({ name: "Chocolate 85% cacao" });
    await product({ name: "Chocolate 850 cacao" });
    const names = async (q: string) => (await searchAll(dbi, q)).products.map((p) => p.name);
    expect(await names("85%")).toEqual(["Chocolate 85% cacao"]);
    expect(await names("__")).toEqual([]);
  });

  it("fuses keyword and semantic matches", async () => {
    const vec = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0));
    const p = await product({ name: "Bebida de avena", embedding: vec });
    const { products } = await searchAll(dbi, "dairy-free milk", 10, vec);
    expect(products.map((x) => x.id)).toEqual([p.id]);
    expect(products[0]).not.toHaveProperty("embedding");
  });
});
