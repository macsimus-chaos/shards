/** The API's inputs and outputs. They validate requests and describe them in /openapi.json. */
import { z } from "@hono/zod-openapi";

export const TITLE_MAX = 300;

// Postgres can't store a NUL character in text.
const text = z.string().refine((s) => !s.includes("\0"), "Must not contain NUL characters");

// Strict objects throughout: a misspelled "visibility" should fail, not be ignored.
export const Visibility = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("private") }),
    z.strictObject({ kind: z.literal("public") }),
    z.strictObject({ kind: z.literal("friends") }),
    z.strictObject({ kind: z.literal("circle"), circleId: z.uuid() }),
  ])
  .openapi("Visibility");

export const ReplyPolicy = z.enum(["everyone", "friends", "nobody"]).openapi("ReplyPolicy", {
  description: "Who may reply, among the people who can see the Shard",
});

const title = text.trim().min(1).max(TITLE_MAX).nullable();
const body = text.openapi({ description: "Markdown" });

export const NewShard = z
  .strictObject({
    title: title.default(null),
    body,
    visibility: Visibility.default({ kind: "private" }),
    replyPolicy: ReplyPolicy.default("everyone"),
  })
  .openapi("NewShard");

export const NewReply = z
  .strictObject({
    title: title.default(null),
    body,
    // No default: a private reply would be hidden even from the person it answers.
    visibility: Visibility,
    replyPolicy: ReplyPolicy.default("everyone"),
  })
  .openapi("NewReply");

export const ShardEdit = z
  .strictObject({
    title: title.optional(),
    body: body.optional(),
    visibility: Visibility.optional(),
    replyPolicy: ReplyPolicy.optional(),
  })
  .refine((edit) => Object.values(edit).some((value) => value !== undefined), "Nothing to change")
  .openapi("ShardEdit");

export const Profile = z
  .object({ id: z.uuid(), handle: z.string(), displayName: z.string() })
  .openapi("Profile");

export const Shard = z
  .object({
    id: z.uuid(),
    author: Profile,
    parentId: z.uuid().nullable(),
    title: z.string().nullable(),
    body: z.string(),
    visibility: Visibility,
    replyPolicy: ReplyPolicy,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    editedAt: z.iso.datetime().nullable().openapi({ description: "Null if never edited" }),
  })
  .openapi("Shard");

export const Revision = z
  .object({
    id: z.uuid(),
    title: z.string().nullable(),
    body: z.string(),
    visibility: Visibility.openapi({ description: "The audience this version was written for" }),
    replacedAt: z.iso.datetime(),
  })
  .openapi("Revision");

const cursor = z.string().nullable().openapi({ description: "Pass as ?cursor= for the next page; null on the last" });
export const ShardPage = z.object({ items: z.array(Shard), nextCursor: cursor }).openapi("ShardPage");
export const RevisionPage = z.object({ items: z.array(Revision), nextCursor: cursor }).openapi("RevisionPage");

export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  // Microseconds since 1970, then the id. JavaScript dates would lose the microseconds.
  cursor: z.string().regex(/^\d{1,16}\.[0-9a-f-]{36}$/).optional()
    .transform((value, ctx) => {
      if (value === undefined) return null;
      const [micros, id] = value.split(".") as [string, string];
      if (z.uuid().safeParse(id).success) return { micros, id };
      ctx.addIssue({ code: "custom", message: "Not a cursor" });
      return z.NEVER;
    })
    .openapi({ type: "string" }),
});

export const ErrorBody = z
  .object({ error: z.object({ code: z.string(), message: z.string() }) })
  .openapi("Error");

export type Visibility = z.infer<typeof Visibility>;
export type NewShard = z.infer<typeof NewShard>;
export type ShardEdit = z.infer<typeof ShardEdit>;
export type Shard = z.infer<typeof Shard>;
export type Revision = z.infer<typeof Revision>;
export type Page = z.infer<typeof PageQuery>;
