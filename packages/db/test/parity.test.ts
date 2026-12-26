/**
 * Checks the SQL permission rules against packages/permissions on random data.
 * Needs an EMPTY scratch database (TEST_DATABASE_URL) and psql, either on the PATH or in
 * the Docker Compose service named by TEST_PSQL_SERVICE. See .env.example.
 * Everything runs in a transaction that is rolled back.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  belongsInFeed, canView,
  type CircleId, type Shard, type SignedInViewer, type UserId, type Viewer, type Visibility,
} from "../../permissions/src/permissions.ts";

const url = process.env["TEST_DATABASE_URL"];
const schema = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

/** The psql command. Inside the container, Postgres is on its own localhost and port. */
function psql(url: string): [command: string, args: string[]] {
  const service = process.env["TEST_PSQL_SERVICE"];
  if (!service) return ["psql", [url]];
  const inside = new URL(url);
  inside.host = "127.0.0.1:5432";
  return ["docker", ["compose", "exec", "-T", service, "psql", inside.href]];
}

/** Runs SQL on top of a fresh schema and returns the output lines. */
function run(sql: string): string[] {
  assert.ok(url);
  const input = `begin;\n${schema}\n${sql}\nrollback;`;
  const [command, args] = psql(url);
  return execFileSync(command, [...args, "-XqAt", "-v", "ON_ERROR_STOP=1"], {
    input, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"],
  }).split("\n").filter(Boolean);
}

const uuid = (kind: number, n: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Small seeded generator, so a failure can be replayed. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

function world(seed: number) {
  const { chance, pick } = random(seed);
  const sql: string[] = [];
  const userIds = range(8).map((n) => uuid(1, n) as UserId);
  const circleIds = range(3).map((n) => uuid(2, n) as CircleId);
  const sets = () => new Set<UserId>();
  const users = userIds.map((id) => ({
    kind: "user" as const, id, friends: sets(), circles: new Set<CircleId>(),
    muted: sets(), blocked: sets(), blockedBy: sets(),
  }));

  userIds.forEach((id, n) => sql.push(`insert into users (id, handle, display_name) values ('${id}', 'user_${n}', 'U');`));
  circleIds.forEach((id) => sql.push(`insert into circles (id, name) values ('${id}', 'C');`));

  for (const a of users) {
    for (const c of circleIds) {
      const status = pick(["accepted", "invited", "declined", null] as const);
      if (status) sql.push(`insert into circle_members (circle_id, user_id, status) values ('${c}', '${a.id}', '${status}');`);
      if (status === "accepted") a.circles.add(c);
    }
    for (const b of users) {
      if (a === b) continue;
      if (a.id < b.id && chance(0.6)) {
        const accepted = chance(0.7);
        sql.push(`insert into friendships values ('${a.id}', '${b.id}', '${a.id}', now(), ${accepted ? "now()" : "null"});`);
        if (accepted) { a.friends.add(b.id); b.friends.add(a.id); }
      }
      if (chance(0.12)) {
        sql.push(`insert into blocks values ('${a.id}', '${b.id}');`);
        a.blocked.add(b.id); b.blockedBy.add(a.id);
      }
      if (chance(0.12)) {
        sql.push(`insert into mutes values ('${a.id}', '${b.id}');`);
        a.muted.add(b.id);
      }
    }
  }

  const shards: { id: string; shard: Shard }[] = [];
  for (const n of range(200)) {
    const parent = shards.length > 0 && chance(0.6) ? pick(shards) : null;
    const kind = pick(["private", "public", "public", "friends", "circle"] as const);
    const visibility: Visibility = kind === "circle" ? { kind, circleId: pick(circleIds) } : { kind };
    const id = uuid(3, n);
    const authorId = pick(userIds);
    shards.push({ id, shard: { authorId, visibility, replies: "everyone", parent: parent?.shard ?? null } });
    const circle = visibility.kind === "circle" ? `'${visibility.circleId}'` : "null";
    sql.push(`insert into shards (id, author_id, parent_id, visibility, circle_id) values ('${id}', '${authorId}', ${parent ? `'${parent.id}'` : "null"}, '${kind}', ${circle});`);
  }
  const viewers: Viewer[] = [{ kind: "anonymous" }, ...(users satisfies SignedInViewer[])];
  return { sql, shards, viewers };
}

describe("database", { skip: url ? false : "set TEST_DATABASE_URL to run" }, () => {
  for (const seed of range(10)) {
    test(`agrees with the TypeScript rules (random world ${seed})`, () => {
      const { sql, shards, viewers } = world(seed);
      const expected: string[] = [];
      viewers.forEach((viewer, v) => {
        const id = viewer.kind === "user" ? `'${viewer.id}'` : "null";
        sql.push(`select 'see ${v} ' || id from visible_shards(${id});`, `select 'feed ${v} ' || id from feed_shards(${id});`);
        for (const { id, shard } of shards) {
          if (canView(viewer, shard)) expected.push(`see ${v} ${id}`);
          if (belongsInFeed(viewer, shard)) expected.push(`feed ${v} ${id}`);
        }
      });
      assert.ok(expected.length > 0);
      assert.deepEqual(run(sql.join("\n")).sort(), expected.sort());
    });
  }

  const [ana, ben] = [uuid(1, 0), uuid(1, 1)];
  const people = `insert into users (id, handle, display_name) values ('${ana}', 'ana', 'Ana'), ('${ben}', 'ben', 'Ben');`;
  const add = (n: number, author: string, visibility: string, body = "''") =>
    `insert into shards (id, author_id, visibility, body) values ('${uuid(3, n)}', '${author}', '${visibility}', ${body});`;

  test("a backlink from a private Shard shows only to its author", () => {
    const out = run(`${people} ${add(1, ana, "public")} ${add(2, ben, "private")}
      insert into shard_links (source_id, target_id) values ('${uuid(3, 2)}', '${uuid(3, 1)}');
      select 'ana', count(*) from backlinks('${ana}', '${uuid(3, 1)}');
      select 'ben', count(*) from backlinks('${ben}', '${uuid(3, 1)}');`);
    assert.deepEqual(out, ["ana|0", "ben|1"]);
  });

  test("a deleted Shard disappears but its replies stay", () => {
    const out = run(`${people} ${add(1, ana, "public")}
      insert into shards (id, author_id, parent_id, visibility) values ('${uuid(3, 2)}', '${ben}', '${uuid(3, 1)}', 'public');
      update shards set deleted_at = now() where id = '${uuid(3, 1)}';
      select id from visible_shards(null);`);
    assert.deepEqual(out, [uuid(3, 2)]);
  });

  const history = `select 'ana', body from shard_history('${ana}', '${uuid(3, 1)}');
    select 'ben', body from shard_history('${ben}', '${uuid(3, 1)}');`;
  const edit = (set: string) => `update shards set ${set} where id = '${uuid(3, 1)}';`;
  const edited = `select edited_at is not null from shards where id = '${uuid(3, 1)}';`;

  test("editing a public Shard marks it and keeps the old version", () => {
    const out = run(`${people} ${add(1, ana, "public", "'first'")} ${edit("body = 'second'")} ${edited} ${history}`);
    assert.deepEqual(out, ["t", "ana|first", "ben|first"]);
  });

  test("changing only a setting is not an edit", () => {
    const out = run(`${people} ${add(1, ana, "public")} ${edit("replies = 'nobody'")} ${edited} ${history}`);
    assert.deepEqual(out, ["f"]);
  });

  test("private drafts never appear in the history", () => {
    const out = run(`${people} ${add(1, ana, "private", "'draft'")} ${edit("body = 'draft 2'")}
      ${edit("body = 'final', visibility = 'public'")} ${edited} ${history}`);
    assert.deepEqual(out, ["f"]);
  });

  test("making a friends-only Shard public doesn't reveal its earlier versions", () => {
    const out = run(`${people} ${add(1, ana, "friends", "'for friends'")}
      ${edit("body = 'for all', visibility = 'public'")} ${history}`);
    assert.deepEqual(out, ["ana|for friends"]);
  });

  test("a very long Shard saves and is searchable", () => {
    const words = "(select string_agg(md5(i::text), ' ') from generate_series(1, 300000) i)";
    const out = run(`${people} ${add(1, ana, "public", `'dragonfly ' || ${words}`)}
      select length(body) > 9000000 from shards where search @@ to_tsquery('english', 'dragonfly');`);
    assert.deepEqual(out, ["t"]);
  });

  test("a circle Shard must name its circle", () => {
    assert.throws(() => run(`${people} ${add(1, ana, "circle")}`), /circle_shards_have_a_circle/);
  });

  test("a Shard can't be moved to another thread", () => {
    assert.throws(() => run(`${people} ${add(1, ana, "public")} ${add(2, ana, "public")}
      update shards set parent_id = '${uuid(3, 1)}' where id = '${uuid(3, 2)}';`), /cannot be moved/);
  });
});
