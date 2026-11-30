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

export type StartupFacts = {
  configured: Backend;
  recorded: RecordedLocation | null;
  /** Read only when a bucket is configured. Null value: the bucket has no marker. */
  marker?: BucketAnswer<string | null>;
  /**
   * Only when nothing is recorded yet but Images exist and a bucket is
   * configured: where the newest Image's original turned up. Whichever place
   * the app last wrote to is where the library is.
   */
  newestImage?: { onDisk: boolean; inBucket: BucketAnswer<boolean> };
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

  const newest = facts.newestImage;
  if (!newest) throw new Error("The library has Images but the newest one wasn't looked for.");
  if (!newest.inBucket.ok) return bucketTrouble(newest.inBucket);
  // In both places is an instance that ran the copy and then switched over, as
  // the migration steps say to.
  if (newest.inBucket.value) return { action: "adopt", backend: "bucket" };
  if (newest.onDisk) return refuse(messages.libraryOnDisk);
  return refuse(messages.libraryNowhere);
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
    "S3_PREFIX. Moving to another bucket isn't supported yet.",
  markerForeign:
    "This bucket belongs to another Substratum library: its marker holds a different instance " +
    "ID. Check S3_BUCKET and S3_PREFIX. If you moved this library's files into it yourself, " +
    "run `migrate:storage --record-only` to claim it.",
  libraryNowhere:
    "Your newest image is neither on disk nor in the configured bucket, so there's no telling " +
    "where the library is. Check S3_BUCKET and S3_PREFIX. If you moved the files with another " +
    "tool, run `migrate:storage --record-only` to record where they are now.",
  bucketRejected: (detail: string) =>
    `The bucket refused the app: ${detail}. Run \`check:bucket\` to see which permission or ` +
    "setting is wrong.",
  bucketUnreachable: (detail: string) =>
    `Couldn't reach the bucket to check it (${detail}). Starting anyway; it's checked again ` +
    "at the next start.",
};
