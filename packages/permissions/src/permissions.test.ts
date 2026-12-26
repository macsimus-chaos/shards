import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  belongsInFeed, canReply, canView,
  type CircleId, type Shard, type SignedInViewer, type UserId, type Viewer, type Visibility,
} from "./permissions.ts";

const ana = "ana" as UserId; // the author in most tests
const ben = "ben" as UserId; // the person looking
const cat = "cat" as UserId; // a third party
const bookClub = "book-club" as CircleId;

const PRIVATE: Visibility = { kind: "private" };
const PUBLIC: Visibility = { kind: "public" };
const FRIENDS: Visibility = { kind: "friends" };
const CIRCLE: Visibility = { kind: "circle", circleId: bookClub };

const anonymous: Viewer = { kind: "anonymous" };

function user(id: UserId, facts: Partial<Omit<SignedInViewer, "kind" | "id">> = {}): SignedInViewer {
  return {
    kind: "user", id,
    friends: new Set(), circles: new Set(), muted: new Set(),
    blocked: new Set(), blockedBy: new Set(),
    ...facts,
  };
}

function shard(visibility: Visibility, rest: Partial<Shard> = {}): Shard {
  return { authorId: ana, visibility, replies: "everyone", parent: null, ...rest };
}

const friend = user(ben, { friends: new Set([ana]) });
const member = user(ben, { circles: new Set([bookClub]) });
const everything = { friends: new Set([ana]), circles: new Set([bookClub]) };

describe("who can see a Shard", () => {
  //                                                private public friends circle
  const table: [string, Viewer, [boolean, boolean, boolean, boolean]][] = [
    ["the author",                    user(ana),    [true,  true,  true,  true]],
    ["a friend",                      friend,       [false, true,  true,  false]],
    ["a circle member",               member,       [false, true,  false, true]],
    ["a stranger",                    user(ben),    [false, true,  false, false]],
    ["someone signed out",            anonymous,    [false, true,  false, false]],
    ["someone the author blocked",    user(ben, { ...everything, blockedBy: new Set([ana]) }), [false, true, false, false]],
    ["someone who blocked the author", user(ben, { ...everything, blocked: new Set([ana]) }),  [false, true, false, false]],
  ];
  for (const [who, viewer, expected] of table) {
    test(who, () => {
      const actual = [PRIVATE, PUBLIC, FRIENDS, CIRCLE].map((v) => canView(viewer, shard(v)));
      assert.deepEqual(actual, expected);
    });
  }

  test("a member of a different circle sees nothing", () => {
    const other = user(ben, { circles: new Set(["chess" as CircleId]) });
    assert.equal(canView(other, shard(CIRCLE)), false);
  });
});

describe("threads", () => {
  const friendsOnly = shard(FRIENDS);
  const publicReply = shard(PUBLIC, { authorId: cat, parent: friendsOnly });

  test("a public reply does not leak a friends-only thread", () => {
    assert.equal(canView(user(ben), publicReply), false);
    assert.equal(canView(anonymous, publicReply), false);
    assert.equal(canView(friend, publicReply), true);
  });

  test("the thread's author sees replies to it", () => {
    assert.equal(canView(user(ana), publicReply), true);
  });

  test("after an unfriending you keep your own reply, but not the answers to it", () => {
    const answer = shard(PUBLIC, { authorId: ana, parent: publicReply });
    assert.equal(canView(user(cat), publicReply), true);
    assert.equal(canView(user(cat), answer), false);
  });
});

describe("who can reply", () => {
  const reasonFor = (viewer: Viewer, s: Shard) => {
    const decision = canReply(viewer, s);
    return decision.allowed ? "allowed" : decision.reason;
  };

  test("anyone signed in can reply to a public Shard", () => {
    assert.equal(reasonFor(user(ben), shard(PUBLIC)), "allowed");
    assert.equal(reasonFor(anonymous, shard(PUBLIC)), "sign-in-required");
  });

  test("a Shard you can't see reports only that", () => {
    assert.equal(reasonFor(user(ben), shard(PRIVATE)), "not-visible");
    assert.equal(reasonFor(anonymous, shard(FRIENDS)), "not-visible");
  });

  test("a block in either direction stops replies", () => {
    assert.equal(reasonFor(user(ben, { blockedBy: new Set([ana]) }), shard(PUBLIC)), "blocked");
    assert.equal(reasonFor(user(ben, { blocked: new Set([ana]) }), shard(PUBLIC)), "blocked");
  });

  test("a block by the thread's author applies further down", () => {
    const reply = shard(PUBLIC, { authorId: cat, parent: shard(PUBLIC) });
    assert.equal(reasonFor(user(ben, { blockedBy: new Set([ana]) }), reply), "blocked");
  });

  test("the author can restrict or turn off replies", () => {
    const friendsReply = shard(PUBLIC, { replies: "friends" });
    assert.equal(reasonFor(friend, friendsReply), "allowed");
    assert.equal(reasonFor(user(ana), friendsReply), "allowed");
    assert.equal(reasonFor(user(ben), friendsReply), "replies-restricted");
    assert.equal(reasonFor(friend, shard(PUBLIC, { replies: "nobody" })), "replies-restricted");
  });
});

describe("feeds", () => {
  test("muted and blocked people are hidden, but a direct link still works", () => {
    for (const facts of [{ muted: new Set([ana]) }, { blocked: new Set([ana]) }]) {
      assert.equal(belongsInFeed(user(ben, facts), shard(PUBLIC)), false);
      assert.equal(canView(user(ben, facts), shard(PUBLIC)), true);
    }
  });

  test("a feed never includes something you can't see", () => {
    assert.equal(belongsInFeed(user(ben), shard(PRIVATE)), false);
    assert.equal(belongsInFeed(anonymous, shard(PUBLIC)), true);
  });
});
