import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { migrateDatabase } from "./migrate.server";

/**
 * Upgrades a filled database from every release to the current schema, by the
 * path the app takes on startup, and checks nothing in it was lost.
 *
 * The rows are made up from each release's own schema, so a new release or a
 * new table needs no change here. What does is removing or rewriting data on
 * purpose: list the table (`"tags"`) or column (`"images.note"`) below.
 */
const CHANGED_ON_PURPOSE = new Set<string>([]);

const releases = git("tag", "--merged", "HEAD", "--list", "v*", "--sort=-v:refname")
  .split("\n")
  .filter(Boolean);

type Row = Record<string, string | number | null>;
type Column = { name: string; type: string; notnull: number; pk: number };
type ForeignKey = { from: string; table: string; to: string };

let root: string;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), "substratum-upgrade-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// A shallow clone has no tags. Locally that only skips the upgrades; in CI it
// would quietly turn them off.
test.runIf(process.env.CI)("the checkout has the release tags", () => {
  expect(releases).not.toHaveLength(0);
});

describe.each(releases)("upgrading from %s", (release) => {
  test("keeps every row, value and link", () => {
    const sqlite = databaseFrom(release);
    fill(sqlite);
    const before = contents(sqlite);
    expect(before.board_images).toHaveLength(3);

    upgrade(sqlite);

    const after = contents(sqlite);
    for (const [table, rows] of Object.entries(before)) {
      if (CHANGED_ON_PURPOSE.has(table)) continue;
      const kept = Object.keys(rows[0]).filter((c) => !CHANGED_ON_PURPOSE.has(`${table}.${c}`));
      expect(pick(after[table] ?? [], kept), table).toStrictEqual(pick(rows, kept));
    }
    sqlite.close();
  });

  test("ends at the same schema as a new install", () => {
    const upgraded = databaseFrom(release);
    upgrade(upgraded);
    const fresh = new Database(":memory:");
    upgrade(fresh);

    expect(schemaOf(upgraded)).toStrictEqual(schemaOf(fresh));
    upgraded.close();
    fresh.close();
  });
});

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" });
}

function databaseFrom(release: string): Database.Database {
  const folder = join(root, "release");
  mkdirSync(folder);
  // Through a file, because piping the archive into tar has failed with EPIPE.
  const archive = join(root, "release.tar");
  execFileSync("git", ["archive", "-o", archive, `${release}:apps/web/drizzle`], { cwd: "../.." });
  execFileSync("tar", ["-xf", archive, "-C", folder]);

  const sqlite = new Database(join(root, "library.db"));
  sqlite.pragma("journal_mode = WAL");
  migrateDatabase(sqlite, { migrationsFolder: folder, snapshotsDir: join(root, "snapshots") });
  return sqlite;
}

function upgrade(sqlite: Database.Database): void {
  migrateDatabase(sqlite, {
    migrationsFolder: "./drizzle",
    snapshotsDir: join(root, "snapshots"),
  });
}

function tablesOf(sqlite: Database.Database): string[] {
  return sqlite
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY name`,
    )
    .pluck()
    .all() as string[];
}

/**
 * Three rows in every table, the nth linked to the nth of whatever it
 * references. The last leaves out all it can, so making a column required
 * without handling the rows that lack it fails here too.
 */
function fill(sqlite: Database.Database): void {
  sqlite.pragma("foreign_keys = OFF");
  for (const table of tablesOf(sqlite)) {
    const columns = sqlite.pragma(`table_info(${table})`) as Column[];
    const links = sqlite.pragma(`foreign_key_list(${table})`) as ForeignKey[];
    const insert = sqlite.prepare(
      `INSERT INTO ${table} (${columns.map(({ name }) => `"${name}"`).join(", ")})
       VALUES (${columns.map(() => "?").join(", ")})`,
    );
    for (const n of [1, 2, 3]) {
      insert.run(
        columns.map(({ name, type, notnull, pk }) => {
          if (n === 3 && !notnull && !pk) return null;
          const link = links.find(({ from }) => from === name);
          if (type.toLowerCase() === "integer") return n;
          return link ? `${link.table}.${link.to} ${n}` : `${table}.${name} ${n}`;
        }),
      );
    }
  }
  expect(sqlite.pragma("foreign_key_check")).toStrictEqual([]);
  sqlite.pragma("foreign_keys = ON");
}

function contents(sqlite: Database.Database): Record<string, Row[]> {
  return Object.fromEntries(
    tablesOf(sqlite).map((table) => [
      table,
      sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all() as Row[],
    ]),
  );
}

function pick(rows: Row[], columns: string[]): Row[] {
  return rows.map((row) => Object.fromEntries(columns.map((name) => [name, row[name]])));
}

function schemaOf(sqlite: Database.Database) {
  return sqlite
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
    .all();
}
