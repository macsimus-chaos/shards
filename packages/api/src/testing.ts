/** Runs the API on a database of its own, without a network port. */
import assert from "node:assert/strict";
import { createTestDatabase } from "@shards/db/testing";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { connect, type Db } from "./db.ts";

export const BASE_URL = "http://localhost:3000";

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  // The tests assert on what is inside.
  readonly body: any;
}

export interface Person {
  readonly id: string;
  readonly handle: string;
  readonly call: (method: string, path: string, body?: unknown) => Promise<Reply>;
}

export interface TestApi {
  readonly db: Db;
  readonly request: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Reply>;
  /** Signs up someone new. */
  readonly person: (handle: string) => Promise<Person>;
  /** Someone signed out. */
  readonly anonymous: Person["call"];
  readonly close: () => Promise<void>;
}

export async function startTestApi(testDatabaseUrl: string): Promise<TestApi> {
  const database = await createTestDatabase(testDatabaseUrl);
  const { db, close } = connect(database.url);
  const app = createApp({ db, auth: createAuth(db, { baseURL: BASE_URL, secret: "only-for-tests-".repeat(3) }) });

  const request: TestApi["request"] = async (method, path, body, headers = {}) => {
    const response = await app.request(BASE_URL + path, {
      method,
      headers: { ...(body !== undefined && { "content-type": "application/json" }), ...headers },
      ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const isJson = response.headers.get("content-type")?.startsWith("application/json");
    return { status: response.status, headers: response.headers, body: isJson ? await response.json() : null };
  };

  return {
    db,
    request,
    anonymous: (method, path, body) => request(method, path, body),
    person: async (handle) => {
      const { status, body } = await request("POST", "/api/auth/sign-up/email", signUp(handle));
      assert.equal(status, 200, JSON.stringify(body));
      const headers = { authorization: `Bearer ${body.token}` };
      return { id: body.user.id, handle, call: (method, path, input) => request(method, path, input, headers) };
    },
    close: async () => {
      await close();
      await database.drop();
    },
  };
}

export const signUp = (handle: string) =>
  ({ email: `${handle}@example.com`, password: `password of ${handle}`, name: handle.toUpperCase(), handle });
