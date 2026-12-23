import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { asApiUser, createTestDb } from "./testDb";

const USER = "00000000-0000-4000-8000-000000000001";

// Everyone who opens the site holds the public Supabase key, and Supabase exposes every table the API
// roles have privileges on. These tests act as that person.
describe("database access with the public key", () => {
  let pg: PGlite;
  beforeAll(async () => {
    ({ pg } = await createTestDb());
    await pg.exec(`
      insert into auth.users values ('${USER}');
      insert into profiles (id, handle, display_name) values ('${USER}', 'someone', 'Someone');
    `);
  }, 120_000);

  it("a signed-in user can't make themselves an admin", async () => {
    await expect(
      asApiUser(pg, "authenticated", USER, `update profiles set is_admin = true where id = '${USER}'`),
    ).rejects.toThrow(/permission denied/);
    const { rows } = await pg.query<{ is_admin: boolean }>("select is_admin from profiles");
    expect(rows).toEqual([{ is_admin: false }]);
  });

  it("the public roles have no privileges on any table, including ones added later", async () => {
    await pg.exec("create table added_later (id int)");
    const { rows } = await pg.query(`
      select c.relname, r.rolname, p.priv
      from pg_class c
      cross join (values ('anon'), ('authenticated')) as r(rolname)
      cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate')) as p(priv)
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'p')
        and has_table_privilege(r.rolname, c.oid, p.priv)
    `);
    expect(rows).toEqual([]);
  });

  it("every table keeps row-level security on as a second barrier", async () => {
    const { rows } = await pg.query(`
      select relname from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity
        and relname <> 'added_later'
    `);
    expect(rows).toEqual([]);
  });
});
