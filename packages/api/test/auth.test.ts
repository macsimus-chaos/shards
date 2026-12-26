import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { authUsers, users } from "@shards/db/schema";
import { eq } from "drizzle-orm";
import { signUp, startTestApi, type TestApi } from "../src/testing.ts";

const url = process.env["TEST_DATABASE_URL"];

describe("signing in", { skip: url ? false : "set TEST_DATABASE_URL to run" }, () => {
  let api: TestApi;
  before(async () => { api = await startTestApi(url!); });
  after(() => api?.close());

  const register = (details: object) => api.request("POST", "/api/auth/sign-up/email", details);
  const logins = async (email: string) =>
    (await api.db.select().from(authUsers).where(eq(authUsers.email, email))).length;

  test("signing up creates a profile with the same id", async () => {
    const ana = await api.person("ana");
    const { status, body } = await ana.call("GET", "/v1/me");
    assert.equal(status, 200);
    assert.deepEqual(body, { id: ana.id, handle: "ana", displayName: "ANA" });
  });

  test("a taken handle creates nothing", async () => {
    await api.person("first");
    const { status, body } = await register({ ...signUp("first"), email: "second@example.com" });
    assert.equal(status, 422);
    assert.equal(body.code, "HANDLE_TAKEN");
    assert.equal(await logins("second@example.com"), 0);
  });

  test("two sign-ups racing for one handle leave one login and one profile", async () => {
    const results = await Promise.all([1, 2, 3, 4].map((n) =>
      register({ ...signUp("racer"), email: `racer${n}@example.com` })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 422, 422, 422]);
    assert.equal((await api.db.select().from(authUsers).where(eq(authUsers.handle, "racer"))).length, 1);
    assert.equal((await api.db.select().from(users).where(eq(users.handle, "racer"))).length, 1);
  });

  test("a missing or malformed handle is refused", async () => {
    const { handle: _, ...without } = signUp("nohandle");
    for (const details of [without, { ...signUp("x1"), handle: "Not OK" }, { ...signUp("x2"), handle: 7 }]) {
      const { status } = await register(details);
      assert.equal(status, 400);
      assert.equal(await logins(details.email), 0);
    }
  });

  test("signing in needs the right password", async () => {
    await api.person("bo");
    const { email, password } = signUp("bo");
    const wrong = await api.request("POST", "/api/auth/sign-in/email", { email, password: "not the password" });
    assert.equal(wrong.status, 401);
    const right = await api.request("POST", "/api/auth/sign-in/email", { email, password });
    assert.equal(right.status, 200);
  });

  test("a session cookie works too, until you sign out", async () => {
    await api.person("cy");
    const { email, password } = signUp("cy");
    const { headers } = await api.request("POST", "/api/auth/sign-in/email", { email, password });
    const cookie = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    assert.equal((await api.request("GET", "/v1/me", undefined, { cookie })).body.handle, "cy");
    const out = await api.request("POST", "/api/auth/sign-out", {}, { cookie, origin: "http://localhost:3000" });
    assert.equal(out.status, 200);
    assert.equal((await api.request("GET", "/v1/me", undefined, { cookie })).status, 401);
  });

  test("a bad token is an error, not a signed-out visitor", async () => {
    const { status, body } = await api.request("GET", "/v1/me", undefined, { authorization: "Bearer nonsense" });
    assert.equal(status, 401);
    assert.equal(body.error.code, "invalid-token");
    assert.equal((await api.anonymous("GET", "/v1/me")).body.error.code, "sign-in-required");
  });

  test("the login can't drift from the profile", async () => {
    const dee = await api.person("dee");
    assert.equal((await dee.call("POST", "/api/auth/update-user", { name: "Other" })).status, 404);
  });
});
