import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";

const SNAPSHOTS_KEPT = 3;
const SNAPSHOT_NAME = /^library-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/;

/**
 * Whether starting would migrate a database that already holds a library. Reads
 * the same column drizzle's migrator does to decide what is left to run.
 */
export function hasPendingMigrations(sqlite: Database.Database, migrationsFolder: string): boolean {
  const migrated = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!migrated) return false;

  const last = sqlite.prepare("SELECT max(created_at) FROM __drizzle_migrations").pluck().get();
  if (last === null) return false;

  return readMigrationFiles({ migrationsFolder }).some(
    ({ folderMillis }) => folderMillis > Number(last),
  );
}

/**
 * Copies the database into `snapshotsDir` and returns the copy's path. Throws,
 * leaving nothing behind, if it can't.
 *
 * VACUUM INTO rather than copying the file: recent writes may still be in the
 * write-ahead log beside it. It is written under another name first, so a file
 * with a snapshot's name is always a whole one.
 */
export function takeSnapshot(sqlite: Database.Database, snapshotsDir: string): string {
  const name = `library-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
  const path = join(snapshotsDir, name);
  const partial = join(snapshotsDir, "partial.db");

  try {
    mkdirSync(snapshotsDir, { recursive: true });
    rmSync(partial, { force: true });
    sqlite.prepare("VACUUM INTO ?").run(partial);
    flush(partial);
    renameSync(partial, path);
  } catch (error) {
    if (existsSync(partial)) rmSync(partial);
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Couldn't save a snapshot of the database in ${snapshotsDir} before upgrading it (${reason}). ` +
        "Nothing was changed. Check that there is free disk space and that the folder is writable, then start Substratum again.",
      { cause: error },
    );
  }
  return path;
}

/** Removes all but the newest snapshots. Files with any other name are left alone. */
export function pruneSnapshots(snapshotsDir: string): void {
  const snapshots = readdirSync(snapshotsDir)
    .filter((name) => SNAPSHOT_NAME.test(name))
    .sort();
  for (const name of snapshots.slice(0, -SNAPSHOTS_KEPT)) rmSync(join(snapshotsDir, name));
}

/** SQLite doesn't sync what VACUUM INTO writes, so a power cut could lose it. */
function flush(path: string): void {
  const file = openSync(path, "r+");
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}
