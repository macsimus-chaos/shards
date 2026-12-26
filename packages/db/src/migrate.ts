import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

const folder = new URL("../migrations/", import.meta.url);

/**
 * Applies the SQL files in migrations/ that this database hasn't had yet, in name order.
 * Returns their names. To run it from the command line: pnpm db:migrate
 */
export async function migrate(url: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Two servers starting together take turns. Closing the connection releases the lock.
    await client.query("select pg_advisory_lock(hashtext('shards.migrations'))");
    await client.query(`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`);
    const { rows } = await client.query<{ name: string }>("select name from schema_migrations");
    const done = new Set(rows.map((row) => row.name));
    const pending = readdirSync(folder).filter((f) => f.endsWith(".sql") && !done.has(f)).sort();

    for (const name of pending) {
      await client.query("begin");
      await client.query(readFileSync(new URL(name, folder), "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [name]);
      await client.query("commit");
    }
    return pending;
  } finally {
    await client.end(); // also rolls back a migration that failed
  }
}
