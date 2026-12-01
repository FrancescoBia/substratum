/**
 * Moves an instance's stored images between the local data directory and an
 * S3-compatible bucket, and switches the library over to the new place.
 *
 *   pnpm migrate:storage                 # local disk -> bucket
 *   pnpm migrate:storage --to-disk       # bucket -> local disk
 *   pnpm migrate:storage --record-only   # files already moved another way
 *
 * Run it with the bucket settings while the app keeps running on the old ones.
 * The app records where the library lives and refuses to start against
 * anywhere else, so the variables alone never move it; this does:
 *
 *   1. Copies everything missing from the target. The long part, with the app
 *      still serving and saving as usual.
 *   2. Records the switch (and, for a bucket, writes its marker). From then on
 *      the running app refuses uploads and deletions but keeps serving every
 *      image, so nothing new can land in the old place.
 *   3. Copies whatever was saved during step 1.
 *
 * Then the app is restarted with the new settings. Nothing is down at any
 * point; uploads pause between step 2 and the restart.
 *
 * Only keys missing at the target are copied. Stored bytes never change for a
 * given key — every key is under a fresh Image id — so a key already at the
 * target already holds the right bytes. That is only true if a write is
 * all-or-nothing: a bucket PUT is, and a file on disk is made so by writing it
 * elsewhere and renaming it into place.
 *
 * Nothing at the source is deleted or altered, so the old copies stay as a
 * safety net until the operator clears them by hand, and an interrupted run is
 * finished by running it again.
 *
 * Keys are taken from the source rather than rebuilt from the database, so
 * whatever is actually stored is what gets copied, and the layout can change
 * without this script needing to know.
 */
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import Database from "better-sqlite3";
import { dataDir, dbPath, imagesDir, s3Config } from "../app/lib/config.server.ts";
import { readRecordedLocation, recordLocation } from "../app/lib/library-location.server.ts";
import {
  listObjectKeys,
  openObject,
  putObjectFromFile,
  readLibraryMarker,
  RESERVED_PREFIX,
  writeLibraryMarker,
} from "../app/lib/s3.server.ts";

/** How many objects to move at once — enough to hide latency. Every copy
 * streams, so this costs connections rather than memory: four 95 MB videos in
 * flight hold a few buffers each, not 95 MB each. */
const CONCURRENCY = 4;

/**
 * Where files bound for disk are written before being renamed into place.
 * Beside the images directory rather than inside it, so a run interrupted
 * mid-write leaves nothing a later disk-to-bucket copy would mistake for an
 * image; in the same volume, so the rename is atomic.
 */
const partialDir = join(dataDir, ".migrate-partial");
let partials = 0;

const toDisk = process.argv.includes("--to-disk");
const recordOnly = process.argv.includes("--record-only");
const assumeYes = process.argv.includes("--yes") || process.argv.includes("-y");

if (!s3Config) {
  console.error(
    "No bucket is configured, so there is nothing to copy to or from.\n" +
      "Set S3_BUCKET along with its endpoint and credentials, then run this again.",
  );
  process.exit(1);
}

const from = toDisk ? "bucket" : "disk";
const to = toDisk ? "disk" : "bucket";

// The stored prefix always ends in "/"; trimmed here so the label reads cleanly.
const bucket = s3Config.prefix
  ? `${s3Config.bucket}/${s3Config.prefix.replace(/\/$/, "")}`
  : s3Config.bucket;
const label = { disk: imagesDir, bucket: `bucket ${bucket}` };

const sqlite = openDatabase();
const { recorded, wasRecorded } = readRecorded();
await checkMarker();

if (recordOnly) {
  await recordOnlyRun();
  process.exit(0);
}

const firstPass = await copyMissing({ ask: true });
if (firstPass === "failed") process.exit(1);
if (firstPass === "cancelled") process.exit(0);

if (recorded.backend === to) {
  console.log(`\nThe library is already recorded as in ${label[to]}.${restartAdvice()}`);
  process.exit(0);
}

console.log(
  `\nReady to switch the library to ${label[to]}.\n` +
    "From now until you restart it with the new settings, the running app keeps showing every\n" +
    "image but refuses uploads and deletions, so nothing new lands in the old place.",
);
if (!assumeYes && !(await confirm("Switch now?"))) {
  // Deciding not to is a fine outcome, not a failure — exiting non-zero here
  // makes the package manager report a deliberate answer as a crash.
  console.log("Not switched. Run this again when you're ready: it copies only what's missing.");
  process.exit(0);
}

await claim();
console.log(`Switched. The library is recorded as in ${label[to]}.\n`);

console.log("Copying anything saved during the first pass…");
if ((await copyMissing({ ask: false })) === "failed") {
  console.error("The switch is recorded, so re-running this copies only what's still missing.");
  process.exit(1);
}
console.log(restartAdvice());

/**
 * Never created here: the app makes the database when it starts, so a missing
 * file means this is looking in the wrong data directory.
 */
function openDatabase() {
  try {
    return new Database(dbPath, { fileMustExist: true });
  } catch (error) {
    console.error(
      `Couldn't open the database at ${dbPath}: ${error.message}\n` +
        "Run this where the app's data directory is (SUBSTRATUM_DATA_DIR).",
    );
    process.exit(1);
  }
}

/**
 * Nothing recorded means the app refused to adopt a location at startup — a
 * library split between disk and bucket, say, from before the check existed. It
 * is taken to be where it is moving from, under a new instance ID that the
 * switch records.
 */
function readRecorded() {
  let location = null;
  try {
    location = readRecordedLocation(sqlite);
  } catch (error) {
    if (!/no such table/.test(error.message)) throw error;
    console.error(
      "This database predates the storage check. Start the app once on this version, which\n" +
        "updates the database even if it then refuses to start, and run this again.",
    );
    process.exit(1);
  }
  return {
    recorded: location ?? { backend: from, instanceId: randomUUID() },
    wasRecorded: location !== null,
  };
}

/**
 * The bucket must be this library's own, or unclaimed when moving into it, so
 * images never get copied into or out of another instance's bucket.
 */
async function checkMarker() {
  // Recording the library as on disk writes nothing to the bucket.
  if (recordOnly && to === "disk") return;
  const marker = await readLibraryMarker(s3Config);
  if (marker === recorded.instanceId) return;

  if (marker === null) {
    if (!wasRecorded || recordOnly) return;
    if (recorded.backend === "disk" && to === "bucket") return;
    console.error(
      recorded.backend === "disk"
        ? `${label.bucket} has no Substratum marker, and the library is recorded as on local disk,\n` +
            "so there's nothing of this library's in it to copy back. Check S3_BUCKET and S3_PREFIX."
        : `${label.bucket} has no Substratum marker, but the library is recorded as in a bucket.\n` +
            "This isn't the bucket the library is in: check S3_BUCKET and S3_PREFIX.",
    );
    process.exit(1);
  }

  console.error(
    `${label.bucket} belongs to another Substratum library: its marker holds a different\n` +
      "instance ID. Check S3_BUCKET and S3_PREFIX.",
  );
  if (!recordOnly) process.exit(1);
  console.error("--record-only will claim it for this library, replacing that marker.\n");
}

/** Records the target as the library's location, marking the bucket as ours first. */
async function claim() {
  if (to === "bucket") await writeLibraryMarker(s3Config, recorded.instanceId);
  recordLocation(sqlite, { backend: to, instanceId: recorded.instanceId });
}

/**
 * For a library whose files were moved some other way — rclone, a provider's
 * own transfer tool — so the app will start against where they are now.
 */
async function recordOnlyRun() {
  console.log(`Recording the library as in ${label[to]} without copying anything.`);
  console.log("Only do this if every image is already there: anything missing shows as broken.\n");
  if (!assumeYes && !(await confirm("Record it?"))) {
    console.log("Cancelled. Nothing was recorded.");
    return;
  }
  await claim();
  console.log(`Recorded.${restartAdvice()}`);
}

function restartAdvice() {
  const settings =
    to === "bucket"
      ? "give the app the same S3_* variables"
      : "remove the S3_* variables from the app's settings";
  return `\nNow ${settings} and restart it. ${label[from]} is untouched.`;
}

/**
 * Copies every key the source has and the target lacks. `ask` confirms first;
 * the pass after the switch doesn't, since stopping there would leave uploads
 * paused with files still missing.
 */
async function copyMissing({ ask }) {
  const [sourceKeys, targetKeys] = await Promise.all([keysIn(from), keysIn(to)]);
  const alreadyThere = new Set(targetKeys);
  const keys = sourceKeys.filter((key) => !alreadyThere.has(key));

  if (keys.length === 0) {
    console.log(
      sourceKeys.length === 0
        ? `Nothing to copy — ${label[from]} holds no stored images.`
        : `Nothing to copy — all ${sourceKeys.length} file(s) are already in ${label[to]}.`,
    );
    return "done";
  }

  console.log(`Copying ${keys.length} file(s)`);
  console.log(`  from  ${label[from]}`);
  console.log(`  to    ${label[to]}`);
  const skipped = sourceKeys.length - keys.length;
  if (skipped > 0) console.log(`Skipping ${skipped} already there.`);
  console.log("Nothing at the source is deleted or changed.\n");

  if (ask && !assumeYes && !(await confirm("Copy now?"))) {
    console.log("Cancelled. Nothing was copied.");
    return "cancelled";
  }

  if (to === "disk") {
    // Anything here is left over from an interrupted run and was never renamed
    // into place, so it is safe to clear.
    await rm(partialDir, { recursive: true, force: true });
    await mkdir(partialDir, { recursive: true });
  }

  const failures = await copyAll(keys, to === "disk" ? copyToDisk : copyToBucket);
  if (to === "disk") await rm(partialDir, { recursive: true, force: true });

  if (failures.length > 0) {
    console.error(`\n${failures.length} of ${keys.length} could not be copied:`);
    for (const { item, error } of failures.slice(0, 10)) {
      console.error(`  ${item}: ${error.message}`);
    }
    if (failures.length > 10) console.error(`  … and ${failures.length - 10} more`);
    console.error("\nRe-run to retry: only what is still missing is copied.");
    return "failed";
  }

  console.log(`Copied ${keys.length} file(s).`);
  return "done";
}

/** The app's own objects (marker, probes) stay where they are. */
async function keysIn(backend) {
  if (backend === "disk") return localKeys(imagesDir);
  const keys = await listObjectKeys(s3Config, "");
  return keys.filter((key) => !key.startsWith(RESERVED_PREFIX));
}

/** Every file under the images directory, as adapter-relative keys. */
async function localKeys(root) {
  const keys = [];

  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      // An instance that has always used a bucket has no images directory.
      if (error.code === "ENOENT") return;
      throw error;
    }

    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) keys.push(relative(root, full).split(sep).join("/"));
    }
  }

  await walk(root);
  return keys;
}

async function copyToDisk(key) {
  const path = localPathFor(key);
  const partial = join(partialDir, String(partials++));
  const { body } = await openObject(s3Config, key);
  await pipeline(Readable.fromWeb(body), createWriteStream(partial));
  await mkdir(dirname(path), { recursive: true });
  await rename(partial, path);
}

async function copyToBucket(key) {
  await putObjectFromFile(s3Config, key, join(imagesDir, key));
}

/**
 * Where a bucket key lands on disk, refusing anything that would climb out of
 * the images directory. The operator owns the bucket, but a key is still data
 * arriving from elsewhere and it costs nothing to check.
 */
function localPathFor(key) {
  const path = join(imagesDir, key);
  const inside = relative(imagesDir, path);
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error(`refusing to write outside the images directory: ${key}`);
  }
  return path;
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

/** Runs `work` over every item, a few at a time, collecting failures rather
 * than stopping — one unreadable file shouldn't abandon the rest. */
async function copyAll(items, work) {
  const failures = [];
  const tty = process.stdout.isTTY;
  let next = 0;
  let done = 0;

  const runners = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await work(item);
      } catch (error) {
        failures.push({ item, error });
      }
      done++;
      if (tty) process.stdout.write(`\r  ${done}/${items.length}`);
      else if (done % 100 === 0) console.log(`  ${done}/${items.length}`);
    }
  });

  await Promise.all(runners);
  if (tty) process.stdout.write("\n");
  return failures;
}
