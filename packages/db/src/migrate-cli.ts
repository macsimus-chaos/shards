import { migrate } from "./migrate.ts";

const url = process.env["DATABASE_URL"];
if (!url) throw new Error("Set DATABASE_URL. See .env.example.");
const applied = await migrate(url);
console.log(applied.length > 0 ? `Applied ${applied.join(", ")}` : "Already up to date");
