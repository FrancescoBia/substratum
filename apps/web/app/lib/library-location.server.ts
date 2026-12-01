import type { Database } from "better-sqlite3";

/**
 * Where the library lives, and the rules for when the app may start against
 * what it is configured with.
 *
 * Also loaded by `scripts/migrate-storage.mjs` under plain Node, so it takes a
 * raw better-sqlite3 handle rather than the app's Drizzle instance, and imports
 * nothing at runtime.
 */

export type Backend = "disk" | "bucket";

export type RecordedLocation = { backend: Backend; instanceId: string };

/** Null before startup has recorded anything: a fresh install, or one upgrading. */
export function readRecordedLocation(sqlite: Database): RecordedLocation | null {
  const row = sqlite
    .prepare("SELECT backend, instance_id AS instanceId FROM storage_location WHERE id = 1")
    .get() as RecordedLocation | undefined;
  return row ?? null;
}

export function recordLocation(sqlite: Database, location: RecordedLocation): void {
  sqlite
    .prepare(
      `INSERT INTO storage_location (id, backend, instance_id, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET backend = excluded.backend,
         instance_id = excluded.instance_id, updated_at = excluded.updated_at`,
    )
    .run(location.backend, location.instanceId, Date.now());
}

/** Rows from before the location was recorded were all saved wherever it was then. */
export function fillImageBackends(sqlite: Database, backend: Backend): void {
  sqlite.prepare("UPDATE images SET backend = ? WHERE backend IS NULL").run(backend);
}

/**
 * What a call to the bucket came back with, reduced to what the startup check
 * acts on. `unreachable` is a bucket that couldn't answer right now (network,
 * timeout, 5xx); `rejected` is one that answered no (bad credentials, access
 * denied, no such bucket), which retrying won't change.
 */
export type BucketAnswer<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "unreachable" | "rejected"; detail: string };

/** S3 codes that mean the bucket turned the app away, whatever status carried them. */
const REFUSALS = new Set([
  "AccessDenied",
  "AllAccessDisabled",
  "InvalidAccessKeyId",
  "SignatureDoesNotMatch",
  "NoSuchBucket",
  "InvalidMarker",
]);

/** S3 codes for a bucket that couldn't answer in time, carried by a 4xx all the same. */
const TRANSIENT_CODES = new Set(["RequestTimeout", "RequestTimeoutException"]);

/**
 * Sorts a failed bucket call into one that said no and one that couldn't answer.
 * By code as well as status: a batch delete reports a per-key denial inside a
 * 200, which the client raises as a 502. Duck-typed on `S3Error`'s fields, since
 * this module imports nothing at runtime.
 */
export function classifyBucketError(error: unknown): {
  kind: "unreachable" | "rejected";
  detail: string;
} {
  const { status, code, message } = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (typeof status === "number" && typeof code === "string") {
    const transient =
      !REFUSALS.has(code) &&
      (TRANSIENT_CODES.has(code) || status === 408 || status === 429 || status >= 500);
    return { kind: transient ? "unreachable" : "rejected", detail: `${code}: ${String(message)}` };
  }
  return { kind: "unreachable", detail: error instanceof Error ? error.message : String(error) };
}

export type StartupFacts = {
  configured: Backend;
  recorded: RecordedLocation | null;
  /** Read only when a bucket is configured. Null value: the bucket has no marker. */
  marker?: BucketAnswer<string | null>;
  /**
   * Only when nothing is recorded yet but Images exist and a bucket is
   * configured: where their originals turned up, every one of them. Before this
   * check existed, the variables could be flipped without migrating, which
   * leaves a library split between the two.
   */
  originals?: BucketAnswer<{ total: number; inBucket: number; onDiskOnly: number }>;
  libraryEmpty: boolean;
};

export type StartupDecision =
  | { action: "start"; warning?: string }
  | { action: "adopt"; backend: Backend; warning?: string }
  | { action: "refuse"; message: string };

export function decideStartup(facts: StartupFacts): StartupDecision {
  const { configured, recorded, marker } = facts;

  if (recorded) {
    if (recorded.backend === "disk" && configured === "disk") return { action: "start" };
    if (recorded.backend === "disk") return refuse(messages.libraryOnDisk);
    if (configured === "disk") return refuse(messages.libraryInBucket);
    if (!marker) throw new Error("A bucket is configured but its marker wasn't read.");
    if (!marker.ok) return bucketTrouble(marker);
    if (marker.value === recorded.instanceId) return { action: "start" };
    return refuse(marker.value === null ? messages.markerMissing : messages.markerForeign);
  }

  // Nothing recorded: a fresh install, or the first start since this check
  // existed. Work out where the library is, and record that.
  if (configured === "disk") return { action: "adopt", backend: "disk" };
  if (!marker) throw new Error("A bucket is configured but its marker wasn't read.");
  if (!marker.ok) return bucketTrouble(marker);
  if (marker.value !== null) return refuse(messages.markerForeign);
  if (facts.libraryEmpty) return { action: "adopt", backend: "bucket" };

  const originals = facts.originals;
  if (!originals) throw new Error("The library has Images but their originals weren't looked for.");
  if (!originals.ok) return bucketTrouble(originals);
  const { total, inBucket, onDiskOnly } = originals.value;
  if (inBucket === 0)
    return refuse(onDiskOnly > 0 ? messages.libraryOnDisk : messages.libraryNowhere);
  if (onDiskOnly > 0) return refuse(messages.librarySplit(onDiskOnly, total));
  // In both places is an instance that ran the copy and then switched over, as
  // the migration steps used to say to. Originals in neither place were already
  // broken, wherever the library is.
  const lost = total - inBucket;
  return lost > 0
    ? { action: "adopt", backend: "bucket", warning: messages.originalsMissing(lost) }
    : { action: "adopt", backend: "bucket" };
}

/**
 * A bucket that said no stops the app. One that couldn't answer doesn't: a
 * provider blip at boot shouldn't take the whole instance down, so it starts
 * as it would have before this check existed, and is checked again next time.
 */
function bucketTrouble(answer: {
  kind: "unreachable" | "rejected";
  detail: string;
}): StartupDecision {
  if (answer.kind === "rejected") return refuse(messages.bucketRejected(answer.detail));
  return { action: "start", warning: messages.bucketUnreachable(answer.detail) };
}

function refuse(message: string): StartupDecision {
  return { action: "refuse", message };
}

export const messages = {
  libraryOnDisk:
    "Your library is on local disk, but a bucket is configured. Setting S3_BUCKET doesn't move " +
    "anything: run `migrate:storage` to copy the images across and switch, or unset the S3_* " +
    "variables to keep using disk.",
  libraryInBucket:
    "Your library is in a bucket, but no bucket is configured. Set the S3_* variables again, or " +
    "run `migrate:storage --to-disk` to copy the images back to disk and switch.",
  markerMissing:
    "This isn't the bucket your library is in: it has no Substratum marker. Check S3_BUCKET and " +
    "S3_PREFIX. To move to another bucket, copy the old one into it, `_substratum/` included, " +
    "or run `migrate:storage --record-only` once the images are there.",
  markerForeign:
    "This bucket belongs to another Substratum library: its marker holds a different instance " +
    "ID. Check S3_BUCKET and S3_PREFIX. If you moved this library's files into it yourself, " +
    "run `migrate:storage --record-only` to claim it.",
  librarySplit: (onDisk: number, total: number) =>
    `${onDisk} of your ${total} images are only on local disk, and the rest are in the bucket. ` +
    "Run `migrate:storage` to copy the rest into the bucket and switch.",
  originalsMissing: (count: number) =>
    `${count} image(s) have no original on disk or in the bucket, and will show as broken.`,
  libraryNowhere:
    "None of your images is on disk or in the configured bucket, so there's no telling " +
    "where the library is. Check S3_BUCKET and S3_PREFIX. If you moved the files with another " +
    "tool, run `migrate:storage --record-only` to record where they are now.",
  bucketRejected: (detail: string) =>
    `The bucket refused the app: ${detail}. Run \`check:bucket\` to see which permission or ` +
    "setting is wrong.",
  bucketUnreachable: (detail: string) =>
    `Couldn't reach the bucket to check it (${detail}). Starting anyway; it's checked again ` +
    "at the next start.",
};
