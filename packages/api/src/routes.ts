/** The HTTP side of /v1: each route's description, and the function that answers it. */
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { users } from "@shards/db/schema";
import { eq } from "drizzle-orm";
import { HANDLE } from "./auth.ts";
import type { Db } from "./db.ts";
import { signInRequired } from "./errors.ts";
import {
  ErrorBody, NewReply, NewShard, PageQuery, Profile, RevisionPage, Shard, ShardEdit, ShardPage,
} from "./schemas.ts";
import {
  createShard, deleteRevision, editShard, listReplies, listRevisions, readShard, replyToShard,
} from "./shards.ts";

/** `viewer` is the signed-in user's id, or null. */
export type Env = { Variables: { viewer: string | null } };

const ERRORS = {
  400: "The request is malformed",
  401: "Not signed in",
  403: "You can see this, but can't do that to it",
  404: "It doesn't exist, or you can't see it",
  413: "The request is too large",
  422: "You're not a member of that circle",
} as const;

const json = <T extends z.ZodType>(schema: T, description: string) =>
  ({ description, content: { "application/json": { schema } } });
const input = <T extends z.ZodType>(schema: T) =>
  ({ required: true, content: { "application/json": { schema } } });
const errors = (...statuses: (keyof typeof ERRORS)[]) =>
  Object.fromEntries(statuses.map((status) => [status, json(ErrorBody, ERRORS[status])]));

const signedIn = [{ bearer: [] }, { cookie: [] }];
const optional = [...signedIn, {}];
const shardId = z.object({ id: z.uuid() });
const revisionId = shardId.extend({ revisionId: z.uuid() });

const routes = {
  me: createRoute({
    method: "get", path: "/v1/me", summary: "Your profile", security: signedIn,
    responses: { 200: json(Profile, "Your profile"), ...errors(401) },
  }),
  create: createRoute({
    method: "post", path: "/v1/shards", summary: "Create a Shard", security: signedIn,
    request: { body: input(NewShard) },
    responses: { 201: json(Shard, "The new Shard"), ...errors(400, 401, 413, 422) },
  }),
  read: createRoute({
    method: "get", path: "/v1/shards/{id}", summary: "Read a Shard", security: optional,
    request: { params: shardId },
    responses: { 200: json(Shard, "The Shard"), ...errors(400, 401, 404) },
  }),
  edit: createRoute({
    method: "patch", path: "/v1/shards/{id}", summary: "Edit your Shard", security: signedIn,
    description: "Leave out what you don't want to change. Unless the Shard is private, the old version is kept.",
    request: { params: shardId, body: input(ShardEdit) },
    responses: { 200: json(Shard, "The edited Shard"), ...errors(400, 401, 403, 404, 413, 422) },
  }),
  replies: createRoute({
    method: "get", path: "/v1/shards/{id}/replies", summary: "List direct replies, oldest first", security: optional,
    request: { params: shardId, query: PageQuery },
    responses: { 200: json(ShardPage, "The replies you can see"), ...errors(400, 401, 404) },
  }),
  reply: createRoute({
    method: "post", path: "/v1/shards/{id}/replies", summary: "Reply to a Shard", security: signedIn,
    request: { params: shardId, body: input(NewReply) },
    responses: { 201: json(Shard, "Your reply"), ...errors(400, 401, 403, 404, 413, 422) },
  }),
  revisions: createRoute({
    method: "get", path: "/v1/shards/{id}/revisions", summary: "List earlier versions, newest first",
    security: optional,
    request: { params: shardId, query: PageQuery },
    responses: { 200: json(RevisionPage, "The versions you can see"), ...errors(400, 401, 404) },
  }),
  deleteRevision: createRoute({
    method: "delete", path: "/v1/shards/{id}/revisions/{revisionId}", summary: "Delete an earlier version for good",
    security: signedIn,
    request: { params: revisionId },
    responses: { 204: { description: "Deleted" }, ...errors(400, 401, 403, 404) },
  }),
};

export function addRoutes(app: OpenAPIHono<Env>, db: Db): void {
  app.openapi(routes.me, async (c) => {
    const viewer = c.get("viewer");
    if (viewer === null) throw signInRequired();
    const [profile] = await db
      .select({ id: users.id, handle: users.handle, displayName: users.displayName })
      .from(users).where(eq(users.id, viewer));
    if (!profile) throw new Error(`User ${viewer} has no profile`);
    return c.json(profile, 200);
  });
  app.openapi(routes.create, async (c) =>
    c.json(await createShard(db, c.get("viewer"), c.req.valid("json")), 201));
  app.openapi(routes.read, async (c) =>
    c.json(await readShard(db, c.get("viewer"), c.req.valid("param").id), 200));
  app.openapi(routes.edit, async (c) =>
    c.json(await editShard(db, c.get("viewer"), c.req.valid("param").id, c.req.valid("json")), 200));
  app.openapi(routes.replies, async (c) =>
    c.json(await listReplies(db, c.get("viewer"), c.req.valid("param").id, c.req.valid("query")), 200));
  app.openapi(routes.reply, async (c) =>
    c.json(await replyToShard(db, c.get("viewer"), c.req.valid("param").id, c.req.valid("json")), 201));
  app.openapi(routes.revisions, async (c) =>
    c.json(await listRevisions(db, c.get("viewer"), c.req.valid("param").id, c.req.valid("query")), 200));
  app.openapi(routes.deleteRevision, async (c) => {
    const { id, revisionId } = c.req.valid("param");
    await deleteRevision(db, c.get("viewer"), id, revisionId);
    return c.body(null, 204);
  });

  describeAuth(app);
}

/** Better Auth answers these itself, so they only need describing. */
function describeAuth(app: OpenAPIHono<Env>): void {
  const email = z.email();
  const password = z.string().min(8).max(128);
  const session = json(z.object({ token: z.string(), user: z.object({ id: z.uuid() }).loose() }),
    "Signed in. Sets a session cookie; or send the token as `Authorization: Bearer <token>`.");
  const register = app.openAPIRegistry.registerPath.bind(app.openAPIRegistry);

  register({
    method: "post", path: "/api/auth/sign-up/email", summary: "Create an account and sign in",
    request: { body: input(z.object({
      email, password,
      name: z.string().openapi({ description: "Your display name" }),
      handle: z.string().regex(HANDLE),
    })) },
    responses: { 200: session, 400: { description: "Invalid details" }, 422: { description: "Email or handle taken" } },
  });
  register({
    method: "post", path: "/api/auth/sign-in/email", summary: "Sign in",
    request: { body: input(z.object({ email, password })) },
    responses: { 200: session, 401: { description: "Wrong email or password" } },
  });
  register({
    method: "post", path: "/api/auth/sign-out", summary: "Sign out", security: signedIn,
    responses: { 200: { description: "Signed out" } },
  });
}
