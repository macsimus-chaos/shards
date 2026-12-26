/** Loads what packages/permissions needs to decide who may reply. */
import { blocks, circleMembers, friendships, shards } from "@shards/db/schema";
import {
  canReply, type CircleId, type ReplyDecision, type Shard, type SignedInViewer, type UserId,
} from "@shards/permissions";
import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import type { Db } from "./db.ts";
import { toVisibility } from "./shards.ts";

/** The Shard must exist and not be deleted: the rules know nothing about deletion. */
export async function mayReply(db: Db, viewerId: string | null, shardId: string): Promise<ReplyDecision> {
  const thread = await loadThread(db, shardId);
  if (viewerId === null) return canReply({ kind: "anonymous" }, thread);
  return canReply(await loadViewer(db, viewerId, thread), thread);
}

/** The Shard with everything above it. Deleted ancestors count, as they do in visible_shards. */
async function loadThread(db: Db, shardId: string): Promise<Shard> {
  const [target] = await db.select({ ancestorIds: shards.ancestorIds }).from(shards).where(eq(shards.id, shardId));
  if (!target) throw new Error(`No Shard ${shardId}`);
  const ids = [...target.ancestorIds, shardId]; // from the start of the thread down
  const rows = await db
    .select({
      id: shards.id, authorId: shards.authorId, visibility: shards.visibility,
      circleId: shards.circleId, replies: shards.replies,
    })
    .from(shards).where(inArray(shards.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));

  let shard: Shard | null = null;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) throw new Error(`Shard ${shardId} is missing its ancestor ${id}`);
    const visibility = toVisibility(row);
    shard = {
      authorId: row.authorId as UserId,
      visibility: visibility.kind === "circle"
        ? { kind: "circle", circleId: visibility.circleId as CircleId }
        : visibility,
      replies: row.replies,
      parent: shard,
    };
  }
  return shard!;
}

/** Only the viewer's relationships with the people in this thread. */
async function loadViewer(db: Db, viewerId: string, thread: Shard): Promise<SignedInViewer> {
  const authors = new Set<string>();
  for (let s: Shard | null = thread; s !== null; s = s.parent) authors.add(s.authorId);
  const people = [...authors];

  const friendRows = await db.select({ low: friendships.userLow, high: friendships.userHigh }).from(friendships)
    .where(and(isNotNull(friendships.acceptedAt), or(
      and(eq(friendships.userLow, viewerId), inArray(friendships.userHigh, people)),
      and(eq(friendships.userHigh, viewerId), inArray(friendships.userLow, people)),
    )));
  const blockRows = await db.select({ by: blocks.blockerId, who: blocks.blockedId }).from(blocks)
    .where(or(
      and(eq(blocks.blockerId, viewerId), inArray(blocks.blockedId, people)),
      and(eq(blocks.blockedId, viewerId), inArray(blocks.blockerId, people)),
    ));
  const circleRows = await db.select({ id: circleMembers.circleId }).from(circleMembers)
    .where(and(eq(circleMembers.userId, viewerId), eq(circleMembers.status, "accepted")));

  return {
    kind: "user",
    id: viewerId as UserId,
    friends: new Set(friendRows.map((row) => (row.low === viewerId ? row.high : row.low) as UserId)),
    circles: new Set(circleRows.map((row) => row.id as CircleId)),
    blocked: new Set(blockRows.filter((row) => row.by === viewerId).map((row) => row.who as UserId)),
    blockedBy: new Set(blockRows.filter((row) => row.who === viewerId).map((row) => row.by as UserId)),
    muted: new Set(), // not loaded: muting affects feeds, not replies
  };
}
