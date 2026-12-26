import { drizzle, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import pg from "pg";

/** A connection pool or an open transaction. */
export type Db = PgDatabase<NodePgQueryResultHKT, Record<string, never>>;

export function connect(url: string): { db: Db; close: () => Promise<void> } {
  const pool = new pg.Pool({ connectionString: url });
  // Without a listener, losing an idle connection would stop the whole process.
  pool.on("error", (error) => console.error("Idle database connection failed", error));
  return { db: drizzle(pool), close: () => pool.end() };
}
