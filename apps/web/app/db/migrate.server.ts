import { rmSync } from "node:fs";
import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { hasPendingMigrations, pruneSnapshots, takeSnapshot } from "./snapshot.server";

/**
 * Brings the database up to date, then turns foreign keys on for normal use.
 *
 * They have to be off meanwhile. A change SQLite can't make in place has
 * drizzle rebuild the table and drop the old one, and with foreign keys on that
 * drop cascades: every Board and Tag link goes, without an error. The generated
 * SQL does turn them off, but drizzle runs it in a transaction, where SQLite
 * ignores that. better-sqlite3 opens with them on, so off has to be explicit.
 *
 * With them off nothing vouches for the links, hence the check. It runs on
 * every start because migrations are already committed by then: checking only
 * after migrating would let a restart walk past the damage.
 *
 * An existing library is snapshotted first, since migrations only go forwards.
 */
export function migrateDatabase(
  sqlite: Database.Database,
  { migrationsFolder, snapshotsDir }: { migrationsFolder: string; snapshotsDir: string },
): void {
  const snapshot = hasPendingMigrations(sqlite, migrationsFolder)
    ? takeSnapshot(sqlite, snapshotsDir)
    : null;
  if (snapshot) console.log(`[database] saved a snapshot before upgrading: ${snapshot}`);

  sqlite.pragma("foreign_keys = OFF");
  try {
    migrate(drizzle(sqlite), { migrationsFolder });
  } catch (error) {
    // Rolled back, so the snapshot equals the database. Kept, a container that
    // restarts on failure would soon replace every older one with copies of it.
    if (snapshot) rmSync(snapshot, { force: true });
    throw error;
  }

  const violations = sqlite.pragma("foreign_key_check") as { table: string }[];
  if (violations.length > 0) {
    const tables = [...new Set(violations.map(({ table }) => table))].sort().join(", ");
    throw new Error(
      `The database has ${violations.length} link(s) to rows that don't exist (in ${tables}), so Substratum won't start. ` +
        `If you just upgraded, go back to the previous version and restore the newest snapshot in ${snapshotsDir}. ` +
        "Then please report it: https://github.com/FrancescoBia/substratum/issues",
    );
  }

  sqlite.pragma("foreign_keys = ON");
  if (snapshot) pruneSnapshots(snapshotsDir);
}
