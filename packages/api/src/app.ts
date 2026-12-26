import { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { Auth } from "./auth.ts";
import type { Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import { addRoutes, type Env } from "./routes.ts";

const MEGABYTE = 1024 * 1024;
const limit = (maxSize: number) => bodyLimit({
  maxSize,
  onError: () => { throw new ApiError(413, "too-large", "The request is too large"); },
});

export function createApp({ db, auth }: { db: Db; auth: Auth }): OpenAPIHono<Env> {
  const app = new OpenAPIHono<Env>({
    defaultHook: (result) => {
      if (result.success) return;
      const problems = result.error.issues.map(({ path, message }) =>
        path.length > 0 ? `${path.join(".")}: ${message}` : message);
      throw new ApiError(400, "invalid-request", problems.join("; "));
    },
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    if (error instanceof HTTPException) { // from Hono itself, such as malformed JSON
      return c.json({ error: { code: "invalid-request", message: error.message } }, error.status);
    }
    console.error(error);
    return c.json({ error: { code: "internal", message: "Something went wrong" } }, 500);
  });
  app.notFound((c) => c.json({ error: { code: "not-found", message: "Not found" } }, 404));

  app.use("/api/auth/*", limit(MEGABYTE / 16));
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.use("/v1/*", limit(10 * MEGABYTE));
  app.use("/v1/*", async (c, next) => {
    const { headers, response: session } = await auth.api.getSession({
      headers: c.req.raw.headers, returnHeaders: true,
    });
    // Otherwise an expired token would quietly turn your own Shards into 404s.
    if (!session && c.req.header("authorization")) {
      throw new ApiError(401, "invalid-token", "The token is invalid or has expired");
    }
    c.set("viewer", session?.user.id ?? null);
    c.header("Cache-Control", "no-store"); // answers depend on who is asking
    for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
    await next();
  });
  addRoutes(app, db);

  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", { type: "http", scheme: "bearer" });
  app.openAPIRegistry.registerComponent("securitySchemes", "cookie", {
    type: "apiKey", in: "cookie", name: "better-auth.session_token",
  });
  app.doc31("/openapi.json", { openapi: "3.1.0", info: { title: "Shards", version: "0.0.0" } });
  return app;
}
