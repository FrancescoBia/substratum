import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { describe, expect, test } from "vitest";
import { S3Error } from "./s3.server";
import {
  classifyBucketError,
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

  const located = (total: number, inBucket: number, onDiskOnly: number) =>
    decide({
      configured: "bucket",
      marker: answer(null),
      originals: answer({ total, inBucket, onDiskOnly }),
    });

  test("an existing library wholly in the bucket adopts it", () => {
    expect(located(3, 3, 0)).toStrictEqual({ action: "adopt", backend: "bucket" });
  });

  test("an existing library only on disk refuses a bucket until migrated", () => {
    expect(located(3, 0, 3)).toStrictEqual({ action: "refuse", message: messages.libraryOnDisk });
  });

  test("a library split between disk and bucket refuses until the rest is migrated", () => {
    expect(located(3, 2, 1)).toStrictEqual({
      action: "refuse",
      message: messages.librarySplit(1, 3),
    });
  });

  test("originals missing from both places don't stop adoption, but are reported", () => {
    expect(located(3, 2, 0)).toStrictEqual({
      action: "adopt",
      backend: "bucket",
      warning: messages.originalsMissing(1),
    });
  });

  test("an existing library found in neither place refuses", () => {
    expect(located(3, 0, 0)).toStrictEqual({ action: "refuse", message: messages.libraryNowhere });
  });

  test("a bucket that can't be listed starts without recording anything", () => {
    expect(
      decide({ configured: "bucket", marker: answer(null), originals: unreachable }),
    ).toStrictEqual({ action: "start", warning: messages.bucketUnreachable(unreachable.detail) });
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

describe("bucket errors", () => {
  test("throttling and server errors are a bucket that couldn't answer", () => {
    expect(classifyBucketError(new S3Error(503, "SlowDown", "slow down")).kind).toBe("unreachable");
    expect(classifyBucketError(new S3Error(429, "429", "too many")).kind).toBe("unreachable");
    expect(classifyBucketError(new TypeError("fetch failed")).kind).toBe("unreachable");
  });

  test("a timeout is a bucket that couldn't answer, though S3 sends it as a 4xx", () => {
    expect(classifyBucketError(new S3Error(400, "RequestTimeout", "timed out")).kind).toBe(
      "unreachable",
    );
    expect(classifyBucketError(new S3Error(408, "408", "timed out")).kind).toBe("unreachable");
  });

  test("a refusal is a refusal whatever status carried it", () => {
    expect(classifyBucketError(new S3Error(403, "AccessDenied", "denied")).kind).toBe("rejected");
    expect(classifyBucketError(new S3Error(404, "NoSuchBucket", "missing")).kind).toBe("rejected");
    // A per-key denial inside a batch delete's 200 comes back as a 502.
    expect(classifyBucketError(new S3Error(502, "AccessDenied", "denied")).kind).toBe("rejected");
    expect(classifyBucketError(new S3Error(502, "InvalidMarker", "not ours")).kind).toBe(
      "rejected",
    );
  });
});
