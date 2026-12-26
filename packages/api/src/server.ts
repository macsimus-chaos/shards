import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { connect } from "./db.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}. See .env.example.`);
  return value;
}

const secret = required("BETTER_AUTH_SECRET");
if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
const { db, close } = connect(required("DATABASE_URL"));
const auth = createAuth(db, { baseURL: required("BETTER_AUTH_URL"), secret });

const server = serve({ fetch: createApp({ db, auth }).fetch, port: Number(process.env["PORT"] || 3000) }, ({ port }) =>
  console.log(`Listening on http://localhost:${port}`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void close()));
}
