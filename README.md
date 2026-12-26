# Shards

A public API for Markdown posts ("Shards") with social features, plus the apps built on it. Part note-taking system, part social network.

## Layout

| Path | What it is |
|---|---|
| `packages/permissions` | Who can see, reply to and get a Shard in their feed. Pure TypeScript. |
| `packages/db` | PostgreSQL schema, and the same rules in SQL for lists, feeds and search. |
| `packages/api` | Next: the public API (Hono, Zod/OpenAPI, Drizzle, Better Auth). |
| `apps/*` | Later: Dream Journal first, then other niche apps, then the general Shards app. |

## Running the tests

Needs Node 22.18 or newer.

    cd packages/permissions
    node --test

The database tests are skipped unless `TEST_DATABASE_URL` points to an empty scratch database (PostgreSQL 15 or newer) and `psql` is on the PATH. They check that the SQL and TypeScript rules agree.

## Decisions

**Visibility**
- A Shard is private, public, friends-only or for one circle. New Shards are private by default.
- You can see a reply only if you can see everything above it in the thread.
- Every list, search and tag page goes through `visible_shards`. A Shard the viewer can't see is a 404, never a 403.

**Blocks and mutes**
- A block works in both directions and overrides friendship and circle membership. Public Shards stay visible.
- You can't reply below anyone who has blocked you, or whom you have blocked.
- Muting hides someone from your feed, not from a direct link.

**Links**
- `[[<shard id>|Label]]` points to a Shard and survives renames. `[[Some title]]` points to one that doesn't exist yet.
- Backlinks from Shards the viewer can't see stay hidden.

**Templates**
- Templates have typed fields. Editing one adds a version; existing Shards keep theirs.

**Editing**
- Editing a non-private Shard marks it as edited and keeps the old version, visible only to the audience it was written for.
- Private Shards keep no history.
- Authors can delete an old version.
- A Shard can't move to another thread. Deleting one leaves its replies in place.
