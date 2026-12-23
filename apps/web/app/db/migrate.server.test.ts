import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { migrateDatabase } from "./migrate.server";

let folder: string;
let sqlite: Database.Database;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "substratum-migrations-"));
  cpSync("./drizzle", folder, { recursive: true });

  sqlite = new Database(":memory:");
  migrateDatabase(sqlite, folder);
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
  rmSync(folder, { recursive: true, force: true });
});

function addMigration(statements: string[]) {
  const journalPath = join(folder, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  const last = journal.entries.at(-1);
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: "next" });
  writeFileSync(journalPath, JSON.stringify(journal));
  writeFileSync(join(folder, "next.sql"), statements.join("\n--> statement-breakpoint\n"));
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
    migrateDatabase(sqlite, folder);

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

    expect(() => migrateDatabase(sqlite, folder)).toThrow(/board_images, image_tags/);
    expect(() => migrateDatabase(sqlite, folder)).toThrow(/board_images, image_tags/);
  });
});
