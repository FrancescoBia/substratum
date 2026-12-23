import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { migrateDatabase } from "./migrate.server";

let root: string;
let folder: string;
let snapshotsDir: string;
let sqlite: Database.Database;

const start = () => migrateDatabase(sqlite, { migrationsFolder: folder, snapshotsDir });

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  root = mkdtempSync(join(tmpdir(), "substratum-migrations-"));
  folder = join(root, "drizzle");
  snapshotsDir = join(root, "snapshots");
  cpSync("./drizzle", folder, { recursive: true });

  sqlite = new Database(join(root, "library.db"));
  sqlite.pragma("journal_mode = WAL");
  start();
  sqlite.exec(`
    INSERT INTO images (id, storage_key, width, height, format, byte_size, saved_at)
      VALUES ('image-1', 'key-1', 1, 1, 'png', 1, 1), ('image-2', 'key-2', 1, 1, 'png', 1, 2);
    INSERT INTO boards (id, name, created_at) VALUES ('board-1', 'Board', 1);
    INSERT INTO tags (id, name) VALUES ('tag-1', 'tag');
    INSERT INTO board_images (board_id, image_id, added_at)
      VALUES ('board-1', 'image-1', 1), ('board-1', 'image-2', 2);
    INSERT INTO image_tags (image_id, tag_id) VALUES ('image-1', 'tag-1');
  `);
});

afterEach(() => {
  sqlite.close();
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function addMigration(statements: string[]) {
  const journalPath = join(folder, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const last = journal.entries.at(-1);
  journal.entries.push({
    ...last,
    idx: last.idx + 1,
    when: last.when + 1,
    tag: `next-${last.idx + 1}`,
  });
  writeFileSync(journalPath, JSON.stringify(journal));
  writeFileSync(
    join(folder, `next-${last.idx + 1}.sql`),
    statements.join("\n--> statement-breakpoint\n"),
  );
}

/** The statements drizzle-kit generates when a change can't be an ALTER TABLE. */
function rebuildOf(table: string): string[] {
  const { sql } = sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as {
    sql: string;
  };
  return [
    "PRAGMA foreign_keys=OFF;",
    sql.replace(/^CREATE TABLE [`"]?\w+[`"]?/, `CREATE TABLE \`__new_${table}\``),
    `INSERT INTO \`__new_${table}\` SELECT * FROM \`${table}\`;`,
    `DROP TABLE \`${table}\`;`,
    `ALTER TABLE \`__new_${table}\` RENAME TO \`${table}\`;`,
    "PRAGMA foreign_keys=ON;",
  ];
}

const count = (table: string) =>
  sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;

describe("migrateDatabase", () => {
  test.each(["images", "boards", "tags"])("rebuilding %s keeps the rows linked to it", (table) => {
    addMigration(rebuildOf(table));
    start();

    expect(count("__drizzle_migrations")).toBe(
      JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")).entries.length,
    );
    expect(count("images")).toBe(2);
    expect(count("board_images")).toBe(2);
    expect(count("image_tags")).toBe(1);
  });

  test("foreign keys are enforced afterwards", () => {
    expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);

    sqlite.exec("DELETE FROM images WHERE id = 'image-1'");
    expect(count("board_images")).toBe(1);
    expect(count("image_tags")).toBe(0);
  });

  test("refuses a database whose links point at missing rows, every time", () => {
    addMigration(["DELETE FROM images WHERE id = 'image-1';"]);

    expect(start).toThrow(/board_images, image_tags/);
    expect(start).toThrow(/board_images, image_tags/);
  });
});

describe("the snapshot before migrating", () => {
  const snapshots = () => (existsSync(snapshotsDir) ? readdirSync(snapshotsDir).sort() : []);
  const addColumn = (name: string) => addMigration([`ALTER TABLE images ADD ${name} text;`]);

  test("isn't taken for a new database, or when nothing is pending", () => {
    start();
    expect(snapshots()).toStrictEqual([]);
  });

  test("holds the whole library as it was, writes still in the log included", () => {
    expect(readFileSync(join(root, "library.db-wal")).byteLength).toBeGreaterThan(0);
    addColumn("extra");
    start();

    expect(snapshots()).toHaveLength(1);
    const path = join(snapshotsDir, snapshots()[0]);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(path));

    const copy = new Database(path, { readonly: true });
    expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(copy.prepare("SELECT count(*) FROM images").pluck().get()).toBe(2);
    expect(copy.prepare("SELECT count(*) FROM board_images").pluck().get()).toBe(2);
    expect(copy.prepare("SELECT * FROM images").columns()).not.toContainEqual(
      expect.objectContaining({ name: "extra" }),
    );
    copy.close();
  });

  test("stops the upgrade if it can't be saved, leaving the database as it was", () => {
    writeFileSync(snapshotsDir, "a file where the folder should be");
    addColumn("extra");

    expect(start).toThrow(/Couldn't save a snapshot.*Nothing was changed/);
    expect(sqlite.prepare("SELECT * FROM images").columns()).not.toContainEqual(
      expect.objectContaining({ name: "extra" }),
    );
  });

  test("keeps the newest three, and files it didn't make", () => {
    mkdirSync(snapshotsDir);
    const older = [1, 2, 3].map((day) => `library-2020-01-0${day}T00-00-00-000Z.db`);
    for (const name of [...older, "my-own-copy.db"]) writeFileSync(join(snapshotsDir, name), "");
    addColumn("extra");
    start();

    expect(snapshots()).toHaveLength(4);
    expect(snapshots()).not.toContain(older[0]);
    expect(snapshots()).toStrictEqual(
      expect.arrayContaining([older[1], older[2], "my-own-copy.db"]),
    );
  });

  test("a failing migration retried on every restart doesn't push out older ones", () => {
    mkdirSync(snapshotsDir);
    const older = [1, 2, 3].map((day) => `library-2020-01-0${day}T00-00-00-000Z.db`);
    for (const name of older) writeFileSync(join(snapshotsDir, name), "");
    addMigration(["ALTER TABLE missing ADD extra text;"]);

    for (let restart = 0; restart < 4; restart++) expect(start).toThrow();
    expect(snapshots()).toStrictEqual(older);
  });

  test("is kept when the upgrade leaves broken links", () => {
    addMigration(["DELETE FROM images WHERE id = 'image-1';"]);

    expect(start).toThrow(snapshotsDir);
    expect(start).toThrow(snapshotsDir);
    expect(snapshots()).toHaveLength(1);
  });
});
