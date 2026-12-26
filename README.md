# Shards

A public API for Markdown posts ("Shards") with social features, plus the apps built on it. Part note-taking system, part social network.

## Layout

| Path | What it is |
|---|---|
| `packages/permissions` | Who can see, reply to and get a Shard in their feed. Pure TypeScript. |
| `packages/db` | PostgreSQL schema and migrations, and the same rules in SQL for lists, feeds and search. |
| `packages/api` | The public API (Hono, Zod/OpenAPI, Drizzle, Better Auth): sign-in, and creating, reading, editing and replying to Shards. |
| `apps/*` | Later: Dream Journal first, then other niche apps, then the general Shards app. |

## Setup

Needs Node 22.18 or newer, pnpm and Docker. Older versions of Node find no tests, and still report success.

    pnpm install
    pnpm db:up

Copy `.env.example` to `.env` and fill in `BETTER_AUTH_SECRET`. Postgres runs on port 5433, so it can sit beside one you already have.

## Running the tests

    pnpm typecheck
    pnpm test

Tests that need a database are skipped unless `TEST_DATABASE_URL` is set, as it is in `.env.example`. It must point to an empty scratch database (PostgreSQL 15 or newer) whose user may create databases: each API test file makes its own and drops it afterwards. The tests that compare the SQL and TypeScript rules also need `psql`, from the Docker container or your PATH.

## Running the API

    pnpm db:migrate
    pnpm dev

The API describes itself at http://localhost:3000/openapi.json. Sign up at `/api/auth/sign-up/email`, then send the token as `Authorization: Bearer <token>` or use the session cookie.

Migrations are the SQL files in `packages/db/migrations`, applied in name order. Add a file; don't change one that has been applied. `packages/db/src/schema.ts` describes the same tables for Drizzle, and a test checks that the two match.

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
- A reply must say who can see it. Private by default would hide it from the person it answers.
- You can post only to a circle whose invitation you've accepted.
- A Shard can't move to another thread. Deleting one leaves its replies in place.
