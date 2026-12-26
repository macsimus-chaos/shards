/**
 * Drizzle's view of the tables the API uses, for typed queries only. The SQL files in
 * migrations/ define the database; test/schema.test.ts checks that this file matches.
 */
import { boolean, jsonb, pgEnum, pgSchema, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const time = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => time("created_at").notNull().defaultNow();
const updatedAt = () => time("updated_at").notNull().defaultNow();

export const visibility = pgEnum("visibility", ["private", "public", "friends", "circle"]);
export const replyPolicy = pgEnum("reply_policy", ["everyone", "friends", "nobody"]);
export const circleRole = pgEnum("circle_role", ["owner", "member"]);
export const inviteStatus = pgEnum("invite_status", ["invited", "accepted", "declined"]);

// People

export const users = pgTable("users", {
  id: id(),
  handle: text("handle").notNull(),
  displayName: text("display_name").notNull(),
  createdAt: createdAt(),
});

export const friendships = pgTable("friendships", {
  userLow: uuid("user_low").notNull(),
  userHigh: uuid("user_high").notNull(),
  requestedBy: uuid("requested_by").notNull(),
  createdAt: createdAt(),
  acceptedAt: time("accepted_at"),
});

export const blocks = pgTable("blocks", {
  blockerId: uuid("blocker_id").notNull(),
  blockedId: uuid("blocked_id").notNull(),
  createdAt: createdAt(),
});

export const circles = pgTable("circles", {
  id: id(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  createdAt: createdAt(),
});

export const circleMembers = pgTable("circle_members", {
  circleId: uuid("circle_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: circleRole("role").notNull().default("member"),
  status: inviteStatus("status").notNull().default("invited"),
  invitedBy: uuid("invited_by"),
  createdAt: createdAt(),
});

// Shards. Read them through visible_shards, not from this table.

export const shards = pgTable("shards", {
  id: id(),
  authorId: uuid("author_id").notNull(),
  parentId: uuid("parent_id"),
  ancestorIds: uuid("ancestor_ids").array().notNull().default([]),
  visibility: visibility("visibility").notNull().default("private"),
  circleId: uuid("circle_id"),
  replies: replyPolicy("replies").notNull().default("everyone"),
  title: text("title"),
  body: text("body").notNull().default(""),
  categoryId: uuid("category_id"),
  templateVersionId: uuid("template_version_id"),
  fields: jsonb("fields").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  editedAt: time("edited_at"),
  deletedAt: time("deleted_at"),
  // `search` is left out: the database generates it and only search queries need it.
});

export const shardRevisions = pgTable("shard_revisions", {
  id: id(),
  shardId: uuid("shard_id").notNull(),
  title: text("title"),
  body: text("body").notNull(),
  fields: jsonb("fields").notNull(),
  visibility: visibility("visibility").notNull(),
  circleId: uuid("circle_id"),
  replacedAt: time("replaced_at").notNull().defaultNow(),
});

export const shardLinks = pgTable("shard_links", {
  sourceId: uuid("source_id").notNull(),
  targetId: uuid("target_id"),
  targetTitle: text("target_title"),
});

// Better Auth. The property names are the ones it expects.

const auth = pgSchema("auth");

export const authUsers = auth.table("users", {
  id: id(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  handle: text("handle").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const authSessions = auth.table("sessions", {
  id: id(),
  userId: uuid("user_id").notNull(),
  token: text("token").notNull(),
  expiresAt: time("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const authAccounts = auth.table("accounts", {
  id: id(),
  userId: uuid("user_id").notNull(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  password: text("password"),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: time("access_token_expires_at"),
  refreshTokenExpiresAt: time("refresh_token_expires_at"),
  scope: text("scope"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const authVerifications = auth.table("verifications", {
  id: id(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: time("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
