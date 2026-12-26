import { randomUUID } from "node:crypto";
import pg from "pg";
import { migrate } from "./migrate.ts";

/** Creates a migrated database just for one test file, next to the one `url` names. */
export async function createTestDatabase(url: string): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `shards_test_${randomUUID().replaceAll("-", "")}`;
  await run(url, `create database ${name}`);
  const own = new URL(url);
  own.pathname = `/${name}`;
  const drop = () => run(url, `drop database ${name} with (force)`);
  try {
    await migrate(own.href);
  } catch (error) {
    await drop();
    throw error;
  }
  return { url: own.href, drop };
}

async function run(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
