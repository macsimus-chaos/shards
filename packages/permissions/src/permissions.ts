/**
 * Who can see a Shard, who can reply to it, and what reaches a feed.
 *
 * Pure functions: no database, no HTTP. The API loads the facts and asks here.
 */

// Like Kotlin value classes: both are strings, but the compiler won't let you
// pass a UserId where a CircleId belongs.
export type UserId = string & { readonly __brand: "UserId" };
export type CircleId = string & { readonly __brand: "CircleId" };

// Like a sealed interface: a circle Shard cannot exist without its circle.
export type Visibility =
  | { readonly kind: "private" }
  | { readonly kind: "public" }
  | { readonly kind: "friends" }
  | { readonly kind: "circle"; readonly circleId: CircleId };

/** The author's setting for who may reply. */
export type ReplyPolicy = "everyone" | "friends" | "nobody";

export interface Shard {
  readonly authorId: UserId;
  readonly visibility: Visibility;
  readonly replies: ReplyPolicy;
  /** The Shard this one responds to, or null if it starts a thread. */
  readonly parent: Shard | null;
}

export interface SignedInViewer {
  readonly kind: "user";
  readonly id: UserId;
  readonly friends: ReadonlySet<UserId>;
  /** Circles whose invitation this user has accepted. */
  readonly circles: ReadonlySet<CircleId>;
  readonly muted: ReadonlySet<UserId>;
  /** People this user has blocked. */
  readonly blocked: ReadonlySet<UserId>;
  /** People who have blocked this user. */
  readonly blockedBy: ReadonlySet<UserId>;
}

export type Viewer = { readonly kind: "anonymous" } | SignedInViewer;

export type ReplyDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      /** "not-visible" should become a 404, so we never confirm it exists. */
      readonly reason: "not-visible" | "sign-in-required" | "blocked" | "replies-restricted";
    };

/**
 * You can always see your own Shards. Otherwise you must be in the audience of
 * the Shard and of everything above it in the thread, so a reply can never
 * expose a conversation to people who couldn't see what it responds to.
 */
export function canView(viewer: Viewer, shard: Shard): boolean {
  if (isAuthor(viewer, shard)) return true;
  return thread(shard).every((s) => inAudience(viewer, s));
}

export function canReply(viewer: Viewer, shard: Shard): ReplyDecision {
  if (!canView(viewer, shard)) return deny("not-visible");
  if (viewer.kind === "anonymous") return deny("sign-in-required");

  // A block with anyone further up the thread counts too.
  if (thread(shard).some((s) => isBlockedEitherWay(viewer, s.authorId))) return deny("blocked");

  switch (shard.replies) {
    case "everyone":
      return { allowed: true };
    case "friends":
      return isAuthor(viewer, shard) || viewer.friends.has(shard.authorId)
        ? { allowed: true }
        : deny("replies-restricted");
    case "nobody":
      return deny("replies-restricted");
    default:
      return assertNever(shard.replies);
  }
}

/** Muting or blocking someone hides them from your feed, not from a direct link. */
export function belongsInFeed(viewer: Viewer, shard: Shard): boolean {
  if (!canView(viewer, shard)) return false;
  if (viewer.kind === "anonymous") return true;
  return !viewer.muted.has(shard.authorId) && !viewer.blocked.has(shard.authorId);
}

/** Whether one Shard's own setting admits the viewer, ignoring its thread. */
function inAudience(viewer: Viewer, shard: Shard): boolean {
  if (isAuthor(viewer, shard)) return true;

  const { visibility } = shard;
  if (visibility.kind === "public") return true; // even if blocked, as on Twitter
  if (viewer.kind === "anonymous") return false;
  if (isBlockedEitherWay(viewer, shard.authorId)) return false;

  switch (visibility.kind) {
    case "private":
      return false;
    case "friends":
      return viewer.friends.has(shard.authorId);
    case "circle":
      return viewer.circles.has(visibility.circleId);
    default:
      return assertNever(visibility);
  }
}

function isAuthor(viewer: Viewer, shard: Shard): boolean {
  return viewer.kind === "user" && viewer.id === shard.authorId;
}

function isBlockedEitherWay(viewer: SignedInViewer, other: UserId): boolean {
  return viewer.blocked.has(other) || viewer.blockedBy.has(other);
}

/** The Shard followed by everything it responds to, up to the thread's start. */
function thread(shard: Shard): Shard[] {
  const chain: Shard[] = [];
  for (let s: Shard | null = shard; s !== null; s = s.parent) chain.push(s);
  return chain;
}

function deny(reason: Extract<ReplyDecision, { allowed: false }>["reason"]): ReplyDecision {
  return { allowed: false, reason };
}

/** Fails to compile if a switch misses a case: TypeScript's exhaustive `when`. */
function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}
