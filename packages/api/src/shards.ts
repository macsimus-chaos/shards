/** Reading and writing Shards. `viewer` is a user id, or null when signed out. */
import { circleMembers, shardRevisions, shards, users } from "@shards/db/schema";
import { and, asc, desc, eq, getTableColumns, getTableName, type SQL, sql, Subquery } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Db } from "./db.ts";
import { ApiError, notFound, notTheAuthor, signInRequired } from "./errors.ts";
import { saveLinks } from "./links.ts";
import { mayReply } from "./replies.ts";
import type { NewShard, Page, Revision, Shard, ShardEdit, Visibility } from "./schemas.ts";

type Viewer = string | null;

// These functions return rows of a table, so each is named and typed as that table.
// Typed as plain SQL, Drizzle would make every column `never`, which hides mistakes.
const visibleShards = (viewer: Viewer) => rowsOf(shards, sql`visible_shards(${viewer}::uuid)`);
const shardHistory = (viewer: Viewer, id: string) =>
  rowsOf(shardRevisions, sql`shard_history(${viewer}::uuid, ${id}::uuid)`);

function rowsOf<T extends PgTable>(table: T, source: SQL): T {
  const rows = new Subquery(sql`select * from ${source}`, getTableColumns(table), getTableName(table));
  return rows as unknown as T;
}

const shardColumns = {
  id: shards.id,
  author: { id: users.id, handle: users.handle, displayName: users.displayName },
  parentId: shards.parentId,
  title: shards.title,
  body: shards.body,
  visibility: shards.visibility,
  circleId: shards.circleId,
  replies: shards.replies,
  createdAt: shards.createdAt,
  updatedAt: shards.updatedAt,
  editedAt: shards.editedAt,
};

export async function readShard(db: Db, viewer: Viewer, id: string): Promise<Shard> {
  const [row] = await db.select(shardColumns).from(visibleShards(viewer))
    .innerJoin(users, eq(users.id, shards.authorId))
    .where(eq(shards.id, id));
  if (!row) throw notFound();
  return toShard(row);
}

export async function createShard(db: Db, viewer: Viewer, input: NewShard): Promise<Shard> {
  if (viewer === null) throw signInRequired();
  return db.transaction((tx) => insertShard(tx, viewer, null, input));
}

export async function replyToShard(db: Db, viewer: Viewer, parentId: string, input: NewShard): Promise<Shard> {
  return db.transaction(async (tx) => {
    await requireVisible(tx, viewer, parentId); // also rules out deleted Shards
    const decision = await mayReply(tx, viewer, parentId);
    if (!decision.allowed) {
      if (decision.reason === "not-visible") throw notFound();
      if (decision.reason === "sign-in-required") throw signInRequired();
      // One answer for every other reason, so it doesn't announce a block.
      throw new ApiError(403, "cannot-reply", "You can't reply to this Shard");
    }
    if (viewer === null) throw signInRequired();
    return insertShard(tx, viewer, parentId, input);
  });
}

/** Oldest first. Only the replies the viewer can see. */
export async function listReplies(db: Db, viewer: Viewer, parentId: string, page: Page) {
  await requireVisible(db, viewer, parentId);
  const rows = await db.select({ ...shardColumns, micros: micros(shards.createdAt) })
    .from(visibleShards(viewer))
    .innerJoin(users, eq(users.id, shards.authorId))
    .where(and(eq(shards.parentId, parentId), beyond(">", shards.createdAt, shards.id, page)))
    .orderBy(asc(shards.createdAt), asc(shards.id))
    .limit(page.limit + 1);
  return toPage(rows, page.limit, toShard);
}

/** The database's triggers keep the old version and mark the Shard as edited. */
export async function editShard(db: Db, viewer: Viewer, id: string, edit: ShardEdit): Promise<Shard> {
  return db.transaction(async (tx) => {
    const author = await requireAuthor(tx, viewer, id);
    // Locked, so two edits at once can't leave one's body with the other's links.
    const [current] = await tx.select({ circleId: shards.circleId, deletedAt: shards.deletedAt })
      .from(shards).where(eq(shards.id, id)).for("update");
    if (!current || current.deletedAt !== null) throw notFound();

    const { visibility } = edit;
    // Someone who has left a circle can still edit what they posted there.
    if (visibility?.kind === "circle" && visibility.circleId !== current.circleId) {
      await requireMembership(tx, author, visibility.circleId);
    }
    await tx.update(shards).set({
      ...(edit.title !== undefined && { title: edit.title }),
      ...(edit.body !== undefined && { body: edit.body }),
      ...(edit.replyPolicy !== undefined && { replies: edit.replyPolicy }),
      ...(visibility !== undefined && fromVisibility(visibility)),
    }).where(eq(shards.id, id));
    if (edit.body !== undefined) await saveLinks(tx, id, edit.body);
    return readShard(tx, viewer, id);
  });
}

/** Newest first. Only the versions written for an audience that includes the viewer. */
export async function listRevisions(db: Db, viewer: Viewer, id: string, page: Page) {
  await requireVisible(db, viewer, id);
  const rows = await db.select({ ...getTableColumns(shardRevisions), micros: micros(shardRevisions.replacedAt) })
    .from(shardHistory(viewer, id))
    .where(beyond("<", shardRevisions.replacedAt, shardRevisions.id, page))
    .orderBy(desc(shardRevisions.replacedAt), desc(shardRevisions.id))
    .limit(page.limit + 1);
  return toPage(rows, page.limit, (row): Revision => ({
    id: row.id,
    title: row.title,
    body: row.body,
    visibility: toVisibility(row),
    replacedAt: row.replacedAt.toISOString(),
  }));
}

export async function deleteRevision(db: Db, viewer: Viewer, id: string, revisionId: string): Promise<void> {
  await requireAuthor(db, viewer, id);
  const deleted = await db.delete(shardRevisions)
    .where(and(eq(shardRevisions.id, revisionId), eq(shardRevisions.shardId, id)))
    .returning({ id: shardRevisions.id });
  if (deleted.length === 0) throw notFound();
}

// Checks ---------------------------------------------------------------------

/** Returns the author's id. */
async function requireVisible(db: Db, viewer: Viewer, id: string): Promise<string> {
  const [row] = await db.select({ authorId: shards.authorId }).from(visibleShards(viewer)).where(eq(shards.id, id));
  if (!row) throw notFound();
  return row.authorId;
}

/** 404 before 401 or 403, so neither confirms that a hidden Shard exists. */
async function requireAuthor(db: Db, viewer: Viewer, id: string): Promise<string> {
  const authorId = await requireVisible(db, viewer, id);
  if (viewer === null) throw signInRequired();
  if (viewer !== authorId) throw notTheAuthor();
  return authorId;
}

async function requireMembership(db: Db, userId: string, circleId: string): Promise<void> {
  const rows = await db.select({ id: circleMembers.circleId }).from(circleMembers).where(and(
    eq(circleMembers.circleId, circleId),
    eq(circleMembers.userId, userId),
    eq(circleMembers.status, "accepted"),
  ));
  // The same answer for a circle that doesn't exist.
  if (rows.length === 0) throw new ApiError(422, "not-in-circle", "You're not a member of that circle");
}

// Helpers --------------------------------------------------------------------

async function insertShard(db: Db, author: string, parentId: string | null, input: NewShard): Promise<Shard> {
  if (input.visibility.kind === "circle") await requireMembership(db, author, input.visibility.circleId);
  const [row] = await db.insert(shards).values({
    authorId: author,
    parentId,
    title: input.title,
    body: input.body,
    replies: input.replyPolicy,
    ...fromVisibility(input.visibility),
  }).returning({ id: shards.id });
  await saveLinks(db, row!.id, input.body);
  return readShard(db, author, row!.id);
}

interface VisibilityColumns {
  readonly visibility: Visibility["kind"];
  readonly circleId: string | null;
}

export function toVisibility({ visibility, circleId }: VisibilityColumns): Visibility {
  if (visibility !== "circle") return { kind: visibility };
  if (circleId === null) throw new Error("A circle Shard has no circle"); // the database forbids it
  return { kind: "circle", circleId };
}

function fromVisibility(v: Visibility): VisibilityColumns {
  return { visibility: v.kind, circleId: v.kind === "circle" ? v.circleId : null };
}

function toShard(row: VisibilityColumns & Pick<Shard, "id" | "author" | "parentId" | "title" | "body"> & {
  readonly replies: Shard["replyPolicy"];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly editedAt: Date | null;
}): Shard {
  return {
    id: row.id,
    author: row.author,
    parentId: row.parentId,
    title: row.title,
    body: row.body,
    visibility: toVisibility(row),
    replyPolicy: row.replies,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editedAt: row.editedAt?.toISOString() ?? null,
  };
}

const micros = (time: PgColumn) => sql<string>`(extract(epoch from ${time}) * 1000000)::bigint::text`;

/** The rows after the cursor, in an order by time and then id. */
function beyond(operator: ">" | "<", time: PgColumn, id: PgColumn, { cursor }: Page): SQL | undefined {
  if (cursor === null) return undefined;
  const at = sql`timestamptz 'epoch' + ${cursor.micros}::bigint * interval '1 microsecond'`;
  return sql`(${time}, ${id}) ${sql.raw(operator)} (${at}, ${cursor.id}::uuid)`;
}

/** Expects one row more than the limit when there is another page. */
function toPage<Row extends { id: string; micros: string }, Item>(
  rows: Row[], limit: number, convert: (row: Row) => Item,
): { items: Item[]; nextCursor: string | null } {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown.map(convert),
    nextCursor: rows.length > limit && last ? `${last.micros}.${last.id}` : null,
  };
}
