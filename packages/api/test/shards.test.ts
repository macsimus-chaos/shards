import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { blocks, circleMembers, circles, friendships, shardLinks, shards } from "@shards/db/schema";
import { eq, sql } from "drizzle-orm";
import { type Person, type Reply, startTestApi, type TestApi } from "../src/testing.ts";

const url = process.env["TEST_DATABASE_URL"];

const PUBLIC = { kind: "public" };
const FRIENDS = { kind: "friends" };
const PRIVATE = { kind: "private" };

describe("Shards", { skip: url ? false : "set TEST_DATABASE_URL to run" }, () => {
  let api: TestApi;
  let ana: Person; // the author in most tests
  let ben: Person; // the other person
  let cat: Person; // a third party
  before(async () => {
    api = await startTestApi(url!);
    [ana, ben, cat] = await Promise.all([api.person("ana"), api.person("ben"), api.person("cat")]);
  });
  after(() => api?.close());
  beforeEach(async () => { // each test starts among strangers
    await api.db.delete(friendships);
    await api.db.delete(blocks);
  });

  const befriend = (a: Person, b: Person) => {
    const [userLow, userHigh] = [a.id, b.id].sort() as [string, string];
    return api.db.insert(friendships).values({ userLow, userHigh, requestedBy: a.id, acceptedAt: new Date() });
  };
  const block = (by: Person, who: Person) => api.db.insert(blocks).values({ blockerId: by.id, blockedId: who.id });
  const circleOf = async (...members: Person[]) => {
    const [circle] = await api.db.insert(circles).values({ name: "Book club" }).returning();
    for (const { id } of members) {
      await api.db.insert(circleMembers).values({ circleId: circle!.id, userId: id, status: "accepted" });
    }
    return circle!.id;
  };
  /** Checks the status and returns the body. */
  const expect = async (status: number, reply: Promise<Reply>) => {
    const { status: actual, body } = await reply;
    assert.equal(actual, status, JSON.stringify(body));
    return body;
  };
  const post = (who: Person, visibility: object, body = "text", rest: object = {}) =>
    expect(201, who.call("POST", "/v1/shards", { body, visibility, ...rest }));
  const reply = (who: Person, to: { id: string }, visibility: object = PUBLIC, body = "reply") =>
    who.call("POST", `/v1/shards/${to.id}/replies`, { body, visibility });
  const read = (who: Person, shard: { id: string }) => who.call("GET", `/v1/shards/${shard.id}`);
  const edit = (who: Person, shard: { id: string }, change: object) =>
    who.call("PATCH", `/v1/shards/${shard.id}`, change);
  const history = async (who: Person, shard: { id: string }): Promise<string[]> =>
    (await expect(200, who.call("GET", `/v1/shards/${shard.id}/revisions`))).items.map((r: { body: string }) => r.body);

  describe("creating and reading", () => {
    test("a new Shard is private unless you say otherwise", async () => {
      const shard = await expect(201, ana.call("POST", "/v1/shards", { title: "Hi", body: "# Hello" }));
      assert.deepEqual(shard.visibility, PRIVATE);
      assert.deepEqual(shard.author, { id: ana.id, handle: "ana", displayName: "ANA" });
      assert.equal(shard.editedAt, null);
      assert.deepEqual(await expect(200, read(ana, shard)), shard);
      await expect(404, read(ben, shard));
      await expect(404, api.anonymous("GET", `/v1/shards/${shard.id}`));
    });

    test("a hidden Shard looks exactly like one that doesn't exist", async () => {
      const hidden = await post(ana, PRIVATE);
      const nothing = { id: randomUUID() };
      for (const act of [
        (s: { id: string }) => read(ben, s),
        (s: { id: string }) => edit(ben, s, { body: "x" }),
        (s: { id: string }) => reply(ben, s),
        (s: { id: string }) => ben.call("GET", `/v1/shards/${s.id}/replies`),
        (s: { id: string }) => ben.call("GET", `/v1/shards/${s.id}/revisions`),
        (s: { id: string }) => ben.call("DELETE", `/v1/shards/${s.id}/revisions/${randomUUID()}`),
        (s: { id: string }) => api.anonymous("PATCH", `/v1/shards/${s.id}`, { body: "x" }),
        (s: { id: string }) => api.anonymous("POST", `/v1/shards/${s.id}/replies`, { body: "x", visibility: PUBLIC }),
      ]) {
        assert.deepEqual(await expect(404, act(hidden)), await expect(404, act(nothing)));
      }
    });

    test("friends-only and circle Shards reach only their audience", async () => {
      await befriend(ana, ben);
      const forFriends = await post(ana, FRIENDS);
      await expect(200, read(ben, forFriends));
      await expect(404, read(cat, forFriends));

      const forCircle = await post(ana, { kind: "circle", circleId: await circleOf(ana, cat) });
      await expect(200, read(cat, forCircle));
      await expect(404, read(ben, forCircle));
    });

    test("you can't post to a circle you haven't joined", async () => {
      const others = await circleOf(ben);
      await api.db.insert(circleMembers).values({ circleId: others, userId: ana.id }); // invited only
      for (const circleId of [others, randomUUID()]) {
        const body = await expect(422, ana.call("POST", "/v1/shards", { body: "", visibility: { kind: "circle", circleId } }));
        assert.equal(body.error.code, "not-in-circle");
      }
    });

    test("signed out, you can read public Shards but not write", async () => {
      const shard = await post(ana, PUBLIC);
      await expect(200, api.anonymous("GET", `/v1/shards/${shard.id}`));
      await expect(401, api.anonymous("POST", "/v1/shards", { body: "x" }));
      await expect(401, api.anonymous("PATCH", `/v1/shards/${shard.id}`, { body: "x" }));
      await expect(401, api.anonymous("POST", `/v1/shards/${shard.id}/replies`, { body: "x", visibility: PUBLIC }));
    });

    test("bad input is a 400", async () => {
      for (const input of [
        {}, "{not json", { body: 5 }, { body: "a\0b" }, { body: "x", title: "" }, { body: "x", title: "t".repeat(301) },
        { body: "x", visiblity: PUBLIC }, { body: "x", visibility: { kind: "circle" } },
        { body: "x", visibility: { kind: "public", circleId: randomUUID() } },
      ]) await expect(400, ana.call("POST", "/v1/shards", input));
      await expect(400, ana.call("GET", "/v1/shards/not-an-id"));
      await expect(400, ana.call("PATCH", `/v1/shards/${randomUUID()}`, {}));
    });

    test("an oversized body is a 413", async () => {
      await expect(413, ana.call("POST", "/v1/shards", { body: "x".repeat(11 * 1024 * 1024) }));
    });
  });

  describe("replying", () => {
    test("replies are listed oldest first, a page at a time", async () => {
      const shard = await post(ana, PUBLIC);
      for (const n of [1, 2, 3, 4, 5]) await expect(201, reply(ben, shard, PUBLIC, `${n}`));
      // Equal times, and times within one millisecond, must not repeat or skip a reply.
      await api.db.execute(sql`update shards set created_at = '2026-01-01 00:00:00.000001Z'
        where parent_id = ${shard.id} and body in ('1', '2', '3')`);
      await api.db.execute(sql`update shards set created_at = '2026-01-01 00:00:00.000002Z'
        where parent_id = ${shard.id} and body in ('4', '5')`);

      const seen: string[] = [];
      let cursor: string | null = "";
      for (let pages = 0; cursor !== null; pages++) {
        assert.ok(pages < 3);
        const page: { items: { body: string }[]; nextCursor: string | null } = await expect(200, api.anonymous(
          "GET", `/v1/shards/${shard.id}/replies?limit=2${cursor && `&cursor=${cursor}`}`));
        seen.push(...page.items.map((r) => r.body));
        cursor = page.nextCursor;
      }
      assert.deepEqual([...seen].sort(), ["1", "2", "3", "4", "5"]);
      assert.deepEqual(seen.slice(3).sort(), ["4", "5"]);
    });

    test("a bad cursor is a 400", async () => {
      const shard = await post(ana, PUBLIC);
      for (const query of ["cursor=x", `cursor=1.${"-".repeat(36)}`, "limit=0", "limit=101"]) {
        await expect(400, ana.call("GET", `/v1/shards/${shard.id}/replies?${query}`));
      }
    });

    test("a reply must say who can see it", async () => {
      const shard = await post(ana, PUBLIC);
      await expect(400, ben.call("POST", `/v1/shards/${shard.id}/replies`, { body: "x" }));
    });

    test("the list leaves out replies you can't see", async () => {
      const shard = await post(ana, PUBLIC);
      await expect(201, reply(ben, shard, PRIVATE));
      assert.equal((await expect(200, ana.call("GET", `/v1/shards/${shard.id}/replies`))).items.length, 0);
      assert.equal((await expect(200, ben.call("GET", `/v1/shards/${shard.id}/replies`))).items.length, 1);
    });

    test("a public reply doesn't leak a friends-only thread", async () => {
      await befriend(ana, ben);
      const answer = await expect(201, reply(ben, await post(ana, FRIENDS)));
      await expect(200, read(ana, answer));
      await expect(404, read(cat, answer));
    });

    test("a block anywhere above stops replies, without saying why", async () => {
      const shard = await post(ana, PUBLIC);
      const answer = await expect(201, reply(cat, shard));
      const closed = await post(ana, PUBLIC, "text", { replyPolicy: "nobody" });
      const restricted = await expect(403, reply(ben, closed));
      await block(ana, ben);
      assert.deepEqual(await expect(403, reply(ben, shard)), restricted);
      assert.deepEqual(await expect(403, reply(ben, answer)), restricted);
      await api.db.delete(blocks);
      await block(ben, ana);
      await expect(403, reply(ben, answer));
    });

    test("the author can limit replies to friends", async () => {
      const shard = await post(ana, PUBLIC, "text", { replyPolicy: "friends" });
      await expect(403, reply(ben, shard));
      await befriend(ana, ben);
      await expect(201, reply(ben, shard));
      await expect(201, reply(ana, shard));
    });

    test("you can't reply to a deleted Shard, but can below it", async () => {
      const shard = await post(ana, PUBLIC);
      const answer = await expect(201, reply(ben, shard));
      await api.db.update(shards).set({ deletedAt: new Date() }).where(eq(shards.id, shard.id));
      await expect(404, reply(ben, shard));
      await expect(404, edit(ana, shard, { body: "x" }));
      await expect(201, reply(cat, answer));
    });
  });

  describe("editing", () => {
    test("only the author can edit", async () => {
      const shard = await post(ana, PUBLIC);
      assert.equal((await expect(403, edit(ben, shard, { body: "mine" }))).error.code, "not-the-author");
      assert.equal((await expect(200, read(ana, shard))).body, "text");
    });

    test("an edit changes only what it names, and keeps the old version", async () => {
      const shard = await post(ana, PUBLIC, "first", { title: "Title" });
      const edited = await expect(200, edit(ana, shard, { body: "second" }));
      assert.equal(edited.title, "Title");
      assert.equal(edited.body, "second");
      assert.notEqual(edited.editedAt, null);
      assert.equal((await expect(200, edit(ana, shard, { title: null }))).title, null);
      assert.deepEqual(await history(ben, shard), ["second", "first"]);
    });

    test("changing a setting is not an edit", async () => {
      const shard = await post(ana, PUBLIC);
      const changed = await expect(200, edit(ana, shard, { replyPolicy: "nobody", visibility: FRIENDS }));
      assert.equal(changed.editedAt, null);
      assert.deepEqual(changed.visibility, FRIENDS);
      assert.deepEqual(await history(ana, shard), []);
    });

    test("widening a Shard doesn't widen its past", async () => {
      await befriend(ana, ben);
      const shard = await post(ana, FRIENDS, "for friends");
      await expect(200, edit(ana, shard, { body: "for all", visibility: PUBLIC }));
      assert.deepEqual(await history(ben, shard), ["for friends"]);
      assert.deepEqual(await history(cat, shard), []);
      assert.equal((await expect(200, read(cat, shard))).body, "for all");
    });

    test("private drafts leave no history", async () => {
      const shard = await post(ana, PRIVATE, "draft");
      await expect(200, edit(ana, shard, { body: "draft 2" }));
      const published = await expect(200, edit(ana, shard, { body: "final", visibility: PUBLIC }));
      assert.equal(published.editedAt, null);
      assert.deepEqual(await history(ana, shard), []);
    });

    test("you can't move a Shard into a circle you're not in, but can edit after leaving one", async () => {
      const shard = await post(ana, PUBLIC);
      await expect(422, edit(ana, shard, { visibility: { kind: "circle", circleId: await circleOf(ben) } }));
      const visibility = { kind: "circle", circleId: await circleOf(ana, ben) };
      await expect(200, edit(ana, shard, { visibility }));
      await api.db.delete(circleMembers).where(eq(circleMembers.userId, ana.id));
      await expect(200, edit(ana, shard, { body: "after leaving", visibility }));
    });
  });

  describe("old versions", () => {
    const revisions = async (who: Person, shard: { id: string }): Promise<{ id: string }[]> =>
      (await expect(200, who.call("GET", `/v1/shards/${shard.id}/revisions`))).items;
    const remove = (who: Person, shard: { id: string }, revision: { id: string }) =>
      who.call("DELETE", `/v1/shards/${shard.id}/revisions/${revision.id}`);

    test("the author can delete one, and the Shard stays marked as edited", async () => {
      const shard = await post(ana, PUBLIC, "one");
      await expect(200, edit(ana, shard, { body: "two" }));
      await expect(200, edit(ana, shard, { body: "three" }));
      const [, oldest] = await revisions(ana, shard);
      await expect(403, remove(ben, shard, oldest!));
      await expect(204, remove(ana, shard, oldest!));
      await expect(404, remove(ana, shard, oldest!));
      assert.deepEqual(await history(ana, shard), ["two"]);
      assert.notEqual((await expect(200, read(ana, shard))).editedAt, null);
    });

    test("one of your Shards is no way to delete another's old version", async () => {
      const theirs = await post(ana, PUBLIC, "one");
      await expect(200, edit(ana, theirs, { body: "two" }));
      const [revision] = await revisions(ben, theirs);
      await expect(404, remove(ben, await post(ben, PUBLIC), revision!));
      assert.deepEqual(await history(ana, theirs), ["one"]);
    });

    test("the history comes a page at a time", async () => {
      const shard = await post(ana, PUBLIC, "1");
      for (const body of ["2", "3", "4"]) await expect(200, edit(ana, shard, { body }));
      const path = `/v1/shards/${shard.id}/revisions?limit=2`;
      const first = await expect(200, ana.call("GET", path));
      const second = await expect(200, ana.call("GET", `${path}&cursor=${first.nextCursor}`));
      const bodies = [...first.items, ...second.items].map((r: { body: string }) => r.body);
      assert.deepEqual(bodies, ["3", "2", "1"]);
      assert.equal(second.nextCursor, null);
    });
  });

  describe("links", () => {
    const linksFrom = async (shard: { id: string }) =>
      (await api.db.select().from(shardLinks).where(eq(shardLinks.sourceId, shard.id)))
        .map((link) => link.targetId ?? link.targetTitle).sort();

    test("follow the body on every save", async () => {
      const target = await post(ana, PUBLIC);
      const shard = await post(ana, PUBLIC, `[[${target.id}|A]] [[Not written yet]] [[${randomUUID()}|gone]]`);
      assert.deepEqual(await linksFrom(shard), [target.id, "Not written yet"].sort());
      await expect(200, edit(ana, shard, { title: "Only the title" }));
      assert.equal((await linksFrom(shard)).length, 2);
      await expect(200, edit(ana, shard, { body: "[[Something else]]" }));
      assert.deepEqual(await linksFrom(shard), ["Something else"]);
    });

    test("a body can hold more links than Postgres allows parameters", async () => {
      const shard = await post(ana, PUBLIC, Array.from({ length: 70_000 }, (_, i) => `[[n${i}]]`).join(""));
      assert.equal((await linksFrom(shard)).length, 70_000);
    });
  });

  test("the OpenAPI document describes every route", async () => {
    const { paths, components } = await expect(200, api.anonymous("GET", "/openapi.json"));
    assert.deepEqual(Object.keys(paths).sort(), [
      "/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/sign-up/email", "/v1/me", "/v1/shards",
      "/v1/shards/{id}", "/v1/shards/{id}/replies", "/v1/shards/{id}/revisions",
      "/v1/shards/{id}/revisions/{revisionId}",
    ]);
    assert.ok(components.schemas.Shard && components.securitySchemes.bearer);
  });
});
