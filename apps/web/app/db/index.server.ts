import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { dbPath, snapshotsDir } from "~/lib/config.server";
import { migrateDatabase } from "./migrate.server";
import * as schema from "./schema";

/**
 * Migrations run automatically on startup — upgrading an instance is
 * `docker compose pull && up`, never a manual migrate step. This module is a
 * singleton, so they run exactly once per process, before the first query.
 */
function connect() {
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  migrateDatabase(sqlite, { migrationsFolder: "./drizzle", snapshotsDir });

  return drizzle(sqlite, { schema });
}

// Vite dev-server module reloads would otherwise open a new connection (and
// re-run migrations) on every change.
const globalForDb = globalThis as unknown as { __substratumDb?: ReturnType<typeof connect> };

export const db = (globalForDb.__substratumDb ??= connect());
export { schema };
