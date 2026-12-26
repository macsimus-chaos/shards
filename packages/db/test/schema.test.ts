/** Checks that src/schema.ts describes the database the migrations really create. */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import pg from "pg";
import { migrate } from "../src/migrate.ts";
import * as schema from "../src/schema.ts";
import { createTestDatabase } from "../src/testing.ts";

const url = process.env["TEST_DATABASE_URL"];
const LEFT_OUT = new Set(["public.shards.search"]);

describe("Drizzle schema", { skip: url ? false : "set TEST_DATABASE_URL to run" }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let client: pg.Client;
  before(async () => {
    database = await createTestDatabase(url!);
    client = new pg.Client({ connectionString: database.url });
    await client.connect();
  });
  after(async () => {
    await client?.end();
    await database?.drop();
  });

  for (const table of Object.values(schema).filter((value) => is(value, PgTable))) {
    const config = getTableConfig(table);
    const name = `${config.schema ?? "public"}.${config.name}`;
    test(name, async () => {
      const { rows } = await client.query<{ name: string; type: string; required: boolean; default: boolean }>(
        `select attname as name, format_type(atttypid, atttypmod) as type,
                attnotnull as required, atthasdef as default
         from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped`, [name]);
      const actual = rows.filter((column) => !LEFT_OUT.has(`${name}.${column.name}`));
      const declared = config.columns.map((column) => ({
        name: column.name, type: column.getSQLType(), required: column.notNull, default: column.hasDefault,
      }));
      const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
      assert.deepEqual(declared.sort(byName), actual.sort(byName));
    });
  }

  for (const type of [schema.visibility, schema.replyPolicy, schema.circleRole, schema.inviteStatus]) {
    test(`enum ${type.enumName}`, async () => {
      const { rows } = await client.query<{ value: string }>(
        "select enumlabel as value from pg_enum where enumtypid = $1::regtype order by enumsortorder", [type.enumName]);
      assert.deepEqual([...type.enumValues], rows.map((row) => row.value));
    });
  }

  test("migrating again changes nothing", async () => {
    assert.deepEqual(await migrate(database.url), []);
  });
});
