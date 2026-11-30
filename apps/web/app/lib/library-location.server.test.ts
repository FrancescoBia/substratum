import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, test } from "vitest";
import {
  decideStartup,
  fillImageBackends,
  messages,
  readRecordedLocation,
  recordLocation,
  type BucketAnswer,
  type StartupFacts,
} from "./library-location.server";

const ours = "instance-1";
const onDisk = { backend: "disk", instanceId: ours } as const;
const inBucket = { backend: "bucket", instanceId: ours } as const;

const answer = <T>(value: T): BucketAnswer<T> => ({ ok: true, value });
const unreachable = { ok: false, kind: "unreachable", detail: "fetch failed" } as const;
const rejected = { ok: false, kind: "rejected", detail: "AccessDenied: Access Denied" } as const;

function decide(facts: Partial<StartupFacts> & Pick<StartupFacts, "configured">) {
  return decideStartup({ recorded: null, libraryEmpty: false, ...facts });
}

describe("with a location recorded", () => {
  test("disk, and no bucket configured: starts", () => {
    expect(decide({ recorded: onDisk, configured: "disk" })).toStrictEqual({ action: "start" });
  });

  test("disk, but a bucket configured: refuses until the library is migrated", () => {
    expect(decide({ recorded: onDisk, configured: "bucket", marker: answer(null) })).toStrictEqual({
      action: "refuse",
      message: messages.libraryOnDisk,
    });
  });

  test("a bucket, but none configured: refuses until it is migrated back", () => {
    expect(decide({ recorded: inBucket, configured: "disk" })).toStrictEqual({
      action: "refuse",
      message: messages.libraryInBucket,
    });
  });

  test("a bucket whose marker is ours: starts", () => {
    expect(
      decide({ recorded: inBucket, configured: "bucket", marker: answer(ours) }),
    ).toStrictEqual({ action: "start" });
  });

  test("a bucket with no marker: refuses, it isn't the library's bucket", () => {
    expect(
      decide({ recorded: inBucket, configured: "bucket", marker: answer(null) }),
    ).toStrictEqual({ action: "refuse", message: messages.markerMissing });
  });

  test("a bucket with another instance's marker: refuses", () => {
    expect(
      decide({ recorded: inBucket, configured: "bucket", marker: answer("instance-2") }),
    ).toStrictEqual({ action: "refuse", message: messages.markerForeign });
  });

  test("a bucket that refuses the credentials: refuses", () => {
    expect(decide({ recorded: inBucket, configured: "bucket", marker: rejected })).toStrictEqual({
      action: "refuse",
      message: messages.bucketRejected(rejected.detail),
    });
  });

  test("a bucket that can't be reached: starts anyway, with a warning", () => {
    expect(decide({ recorded: inBucket, configured: "bucket", marker: unreachable })).toStrictEqual(
      { action: "start", warning: messages.bucketUnreachable(unreachable.detail) },
    );
  });
});

describe("with nothing recorded yet", () => {
  test("an empty library adopts disk when no bucket is configured", () => {
    expect(decide({ configured: "disk", libraryEmpty: true })).toStrictEqual({
      action: "adopt",
      backend: "disk",
    });
  });

  test("an empty library adopts an unclaimed bucket", () => {
    expect(
      decide({ configured: "bucket", libraryEmpty: true, marker: answer(null) }),
    ).toStrictEqual({ action: "adopt", backend: "bucket" });
  });

  test("an empty library won't take another instance's bucket", () => {
    expect(
      decide({ configured: "bucket", libraryEmpty: true, marker: answer("instance-2") }),
    ).toStrictEqual({ action: "refuse", message: messages.markerForeign });
  });

  test("an existing library with no bucket configured adopts disk", () => {
    expect(decide({ configured: "disk" })).toStrictEqual({ action: "adopt", backend: "disk" });
  });

  test("an existing library whose newest image is in the bucket adopts it", () => {
    expect(
      decide({
        configured: "bucket",
        marker: answer(null),
        newestImage: { onDisk: false, inBucket: answer(true) },
      }),
    ).toStrictEqual({ action: "adopt", backend: "bucket" });
  });

  test("a library copied to the bucket and switched over adopts the bucket", () => {
    expect(
      decide({
        configured: "bucket",
        marker: answer(null),
        newestImage: { onDisk: true, inBucket: answer(true) },
      }),
    ).toStrictEqual({ action: "adopt", backend: "bucket" });
  });

  test("an existing library only on disk refuses a bucket until migrated", () => {
    expect(
      decide({
        configured: "bucket",
        marker: answer(null),
        newestImage: { onDisk: true, inBucket: answer(false) },
      }),
    ).toStrictEqual({ action: "refuse", message: messages.libraryOnDisk });
  });

  test("an existing library found in neither place refuses", () => {
    expect(
      decide({
        configured: "bucket",
        marker: answer(null),
        newestImage: { onDisk: false, inBucket: answer(false) },
      }),
    ).toStrictEqual({ action: "refuse", message: messages.libraryNowhere });
  });

  test("an unreachable bucket starts without recording anything", () => {
    expect(decide({ configured: "bucket", marker: unreachable })).toStrictEqual({
      action: "start",
      warning: messages.bucketUnreachable(unreachable.detail),
    });
  });
});

describe("the recorded location", () => {
  function migrated() {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), { migrationsFolder: "./drizzle" });
    return sqlite;
  }

  test("is absent until recorded, then kept as one row", () => {
    const sqlite = migrated();
    expect(readRecordedLocation(sqlite)).toBe(null);

    recordLocation(sqlite, onDisk);
    recordLocation(sqlite, inBucket);

    expect(readRecordedLocation(sqlite)).toStrictEqual(inBucket);
    expect(sqlite.prepare("SELECT count(*) AS rows FROM storage_location").get()).toStrictEqual({
      rows: 1,
    });
  });

  test("fills in only the Images saved before it was recorded", () => {
    const sqlite = migrated();
    const insert = sqlite.prepare(
      `INSERT INTO images (id, storage_key, width, height, format, byte_size, saved_at, backend)
       VALUES (?, ?, 1, 1, 'png', 1, 0, ?)`,
    );
    insert.run("old", "old/original.png", null);
    insert.run("new", "new/original.png", "disk");

    fillImageBackends(sqlite, "bucket");

    expect(sqlite.prepare("SELECT id, backend FROM images ORDER BY id").all()).toStrictEqual([
      { id: "new", backend: "disk" },
      { id: "old", backend: "bucket" },
    ]);
  });
});
