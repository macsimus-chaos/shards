import { shardLinks } from "@shards/db/schema";
import { eq, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { TITLE_MAX } from "./schemas.ts";

export interface Links {
  readonly ids: readonly string[];
  readonly titles: readonly string[];
}

const LINK = /\[\[([^[\]|\n]+)(?:\|[^[\]\n]*)?\]\]/g;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Finds [[<shard id>|Label]] and [[Some title]]. A title too long to be one is not a link. */
export function parseLinks(body: string): Links {
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (const match of body.matchAll(LINK)) {
    const target = match[1]!.trim();
    if (UUID.test(target)) ids.add(target.toLowerCase());
    else if (target !== "" && target.length <= TITLE_MAX) titles.add(target);
  }
  return { ids: [...ids], titles: [...titles] };
}

/** Call in the transaction that saves the body. Links to ids that don't exist are dropped. */
export async function saveLinks(db: Db, sourceId: string, body: string): Promise<void> {
  const { ids, titles } = parseLinks(body);
  await db.delete(shardLinks).where(eq(shardLinks.sourceId, sourceId));
  // Whole arrays as single parameters: a long body can hold more links than Postgres allows parameters.
  if (ids.length > 0) {
    await db.execute(sql`insert into shard_links (source_id, target_id)
      select ${sourceId}::uuid, id from shards where id = any (${sql.param(ids)}::uuid[])`);
  }
  if (titles.length > 0) {
    await db.execute(sql`insert into shard_links (source_id, target_title)
      select ${sourceId}::uuid, title from unnest(${sql.param(titles)}::text[]) as title`);
  }
}
