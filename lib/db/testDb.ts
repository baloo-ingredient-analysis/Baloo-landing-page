// A throwaway in-memory Postgres (PGlite) with OUR migrations applied, for tests only. Supabase
// provides the auth schema, the API roles and the default grants, so those are recreated first:
// that is what makes the access tests meaningful.

import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import type { Db } from "./index";
import * as schema from "./schema";

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

export async function createTestDb(opts: { upTo?: number } = {}): Promise<{ pg: PGlite; dbi: Db }> {
  const pg = new PGlite({ extensions: { vector, pg_trgm } });
  await pg.exec(SUPABASE_STUB);
  const dir = path.join(process.cwd(), "drizzle");
  const journal = JSON.parse(readFileSync(path.join(dir, "meta", "_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  for (const { idx, tag } of journal.entries) {
    if (opts.upTo !== undefined && idx > opts.upTo) break;
    await pg.exec(readFileSync(path.join(dir, `${tag}.sql`), "utf8"));
  }
  return { pg, dbi: drizzle(pg, { schema }) as unknown as Db };
}

/** Run a statement the way a browser holding the public key would: as an API role with a user id. */
export async function asApiUser(
  pg: PGlite,
  role: "anon" | "authenticated",
  userId: string,
  statement: string,
) {
  return pg.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    await tx.exec(`set local role ${role}`);
    return tx.query(statement);
  });
}
