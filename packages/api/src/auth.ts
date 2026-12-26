import { authAccounts, authSessions, authUsers, authVerifications, users } from "@shards/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { bearer } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import type { Db } from "./db.ts";

export const HANDLE = /^[a-z0-9_]{2,30}$/; // the same rule as the users table

export interface AuthOptions {
  /** Where the API is served, such as http://localhost:3000. */
  readonly baseURL: string;
  readonly secret: string;
}

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(db: Db, { baseURL, secret }: AuthOptions) {
  return betterAuth({
    baseURL,
    secret,
    database: drizzleAdapter(db, {
      provider: "pg",
      transaction: true,
      schema: {
        user: authUsers, session: authSessions, account: authAccounts, verification: authVerifications,
      },
    }),
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: { enabled: true },
    plugins: [bearer()],
    // It would change auth.users but not the profile.
    disabledPaths: ["/update-user"],
    user: {
      // Not returned: users.handle is the current one.
      additionalFields: { handle: { type: "string", required: true, returned: false } },
    },
    databaseHooks: {
      user: {
        create: {
          // For a helpful message. The database enforces both rules, and creates the profile.
          before: async (user) => {
            const handle = user["handle"];
            if (typeof handle !== "string" || !HANDLE.test(handle)) {
              throw new APIError("BAD_REQUEST", {
                code: "INVALID_HANDLE",
                message: "A handle is 2 to 30 characters: a-z, 0-9 and _",
              });
            }
            const taken = await db.select({ id: users.id }).from(users).where(eq(users.handle, handle));
            if (taken.length > 0) {
              throw new APIError("UNPROCESSABLE_ENTITY", {
                code: "HANDLE_TAKEN",
                message: "That handle is taken",
              });
            }
          },
        },
      },
    },
  });
}
