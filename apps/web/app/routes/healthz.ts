import Database from "better-sqlite3";
import { dbPath } from "~/lib/config.server";

/**
 * Whether the app can answer and read its database, for Docker's health check
 * and uptime monitors. Public, so it says nothing else about the instance.
 *
 * A bucket is left out on purpose: the app keeps running while one is
 * unreachable, and a restart wouldn't bring it back.
 */
export function loader() {
  const headers = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

  try {
    readDatabase();
    return new Response("ok", { headers });
  } catch (error) {
    console.error("[health] could not read the database", error);
    return new Response("unavailable", { status: 503, headers });
  }
}

/**
 * Through a connection of its own: the app's keeps recent pages in memory, so it
 * would go on answering after the file is damaged or gone.
 */
function readDatabase() {
  const sqlite = new Database(dbPath, { readonly: true });
  try {
    sqlite.prepare("SELECT id FROM owner LIMIT 1").get();
  } finally {
    sqlite.close();
  }
}
