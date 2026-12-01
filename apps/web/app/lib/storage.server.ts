import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { count } from "drizzle-orm";
import { db, schema } from "~/db/index.server";
import { formatRange, resolveRange, type ByteRange, type ResolvedRange } from "./byte-range";
import { imagesDir, s3Config } from "./config.server";
import {
  decideStartup,
  fillImageBackends,
  messages,
  readRecordedLocation,
  recordLocation,
  type Backend,
  classifyBucketError,
  type BucketAnswer,
  type StartupFacts,
} from "./library-location.server";
import {
  deleteObjects,
  getObject,
  headObject,
  listObjectKeys,
  openObject,
  probeAccess,
  putObject,
  putObjectFromFile,
  readLibraryMarker,
  S3Error,
  writeLibraryMarker,
  type S3Config,
} from "./s3.server";

/**
 * Everything that touches stored bytes goes through this interface, so the
 * S3-compatible backend is a second implementation rather than a hunt through
 * the codebase. Local disk stays the default because it needs no
 * configuration: the images sit in the same volume as the database.
 */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  /**
   * Stores the file at `path` without reading it into memory — for a video,
   * which is spooled to disk on arrival and can run to 95 MB.
   *
   * Takes the file: once this resolves, `path` may no longer exist (local disk
   * moves it into place). Callers clean up with a forced remove either way.
   */
  putFile(key: string, path: string): Promise<void>;
  /** Throws {@link StorageNotFound} when the key holds nothing. */
  get(key: string): Promise<Buffer>;
  /**
   * Streams the object, or the one range of it asked for, without holding it in
   * memory — what serving an original needs, since a video is played by asking
   * for pieces of it. Throws {@link StorageNotFound} like `get`, and
   * {@link RangeNotSatisfiable} when no part of the object is in `range`.
   *
   * The caller owns the body and must read it to the end or cancel it.
   */
  open(key: string, range?: ByteRange): Promise<OpenedObject>;
  /** Removes the whole prefix — an Image's original and all its derivatives. */
  deletePrefix(prefix: string): Promise<void>;
}

/**
 * The key holds nothing — as distinct from the backend being unable to say.
 *
 * On local disk those two were effectively one: the only way a read failed was
 * ENOENT, so callers could treat any failure as "gone" and be right. A bucket
 * breaks that. Bad credentials, a throttle that outlives the retries, DNS that
 * stopped resolving — all of them are a backend that cannot answer *right now*,
 * and reporting them as a missing image tells the Owner their library was
 * deleted. Every caller that distinguishes the two branches on this.
 */
export class StorageNotFound extends Error {
  constructor(key: string, options?: { cause?: unknown }) {
    super(`No stored object for ${key}`, options);
    this.name = "StorageNotFound";
  }
}

/**
 * A body on its way out of storage. `range` is null when the body is the whole
 * object — including when a range was asked for and the backend chose to send
 * everything, which HTTP allows and the caller must then honour.
 */
export type OpenedObject = {
  body: ReadableStream<Uint8Array>;
  size: number;
  range: ResolvedRange | null;
};

/** The object exists, but the range asked for lies wholly past its end. */
export class RangeNotSatisfiable extends Error {
  /** Reported back in the 416's `Content-Range`, so the client can ask again. */
  readonly size: number;

  constructor(key: string, size: number) {
    super(`No bytes of ${key} (${size} long) are in the requested range`);
    this.name = "RangeNotSatisfiable";
    this.size = size;
  }
}

class LocalStorage implements Storage {
  constructor() {
    // The directory is this backend's own precondition, so this backend makes
    // it. Leaving it to config.server meant that module had to know which
    // implementation was in play before it could decide whether to bother.
    mkdirSync(imagesDir, { recursive: true });
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = join(imagesDir, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  }

  async putFile(key: string, path: string): Promise<void> {
    const target = join(imagesDir, key);
    await mkdir(dirname(target), { recursive: true });
    try {
      // The spool directory sits in the same volume, so this is normally a
      // rename and costs nothing however large the file.
      await rename(path, target);
    } catch (error) {
      // Unless an operator has mounted them apart, in which case it's a copy.
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      await copyFile(path, target);
      await unlink(path);
    }
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await readFile(join(imagesDir, key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new StorageNotFound(key, { cause: error });
      }
      throw error;
    }
  }

  async open(key: string, range?: ByteRange): Promise<OpenedObject> {
    const path = join(imagesDir, key);

    let size: number;
    try {
      size = (await stat(path)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new StorageNotFound(key, { cause: error });
      }
      throw error;
    }

    const resolved = range ? resolveRange(range, size) : null;
    if (range && !resolved) throw new RangeNotSatisfiable(key, size);

    const stream = createReadStream(path, resolved ?? undefined);
    return {
      body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
      size,
      range: resolved,
    };
  }

  async deletePrefix(prefix: string): Promise<void> {
    await rm(join(imagesDir, prefix), { recursive: true, force: true });
  }
}

/**
 * The same contract against an S3-compatible bucket — R2, B2, MinIO. Bytes are
 * still read and written through the app rather than served from the bucket
 * directly, because `/img/:id/:variant` is where the published-board visibility
 * check lives and handing out bucket URLs would route around it.
 */
class S3Storage implements Storage {
  private readonly config: S3Config;

  constructor(config: S3Config) {
    this.config = config;
  }

  put(key: string, data: Buffer): Promise<void> {
    return putObject(this.config, key, data);
  }

  putFile(key: string, path: string): Promise<void> {
    return putObjectFromFile(this.config, key, path);
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await getObject(this.config, key);
    } catch (error) {
      // 404 is the bucket answering clearly; anything else is it failing to.
      if (error instanceof S3Error && error.status === 404) {
        throw new StorageNotFound(key, { cause: error });
      }
      throw error;
    }
  }

  async open(key: string, range?: ByteRange): Promise<OpenedObject> {
    try {
      return await openObject(this.config, key, range ? formatRange(range) : undefined);
    } catch (error) {
      if (error instanceof S3Error && error.status === 404) {
        throw new StorageNotFound(key, { cause: error });
      }
      // A 416 does not reliably say how large the object is, and the client
      // needs that to ask again — so this rare path pays for one more request.
      if (error instanceof S3Error && error.status === 416) {
        const { size } = await headObject(this.config, key);
        throw new RangeNotSatisfiable(key, size);
      }
      throw error;
    }
  }

  /**
   * S3 has no directories, so the local `rm -r` becomes list-by-prefix and then
   * batch delete. The trailing slash matters: it keeps a listing to the keys
   * *under* this Image's id rather than every key merely starting with it.
   */
  async deletePrefix(prefix: string): Promise<void> {
    const keys = await listObjectKeys(this.config, prefix.endsWith("/") ? prefix : `${prefix}/`);
    if (keys.length > 0) await deleteObjects(this.config, keys);
  }
}

/** Where this process stores bytes, going by its environment variables alone. */
export const storageBackend: Backend = s3Config ? "bucket" : "disk";

/**
 * Raised instead of writing once the recorded location no longer matches this
 * process's configuration: the migration command has switched the library while
 * the app kept running. Reads carry on, so every Image still shows; uploads and
 * deletions wait for the restart with the new settings.
 */
export class StorageMoving extends Error {
  constructor() {
    super(
      "Your library is being moved to another storage location. Uploads and deletions are " +
        "paused until the app restarts with the new settings.",
    );
    this.name = "StorageMoving";
  }
}

/** True from the migration's switch until the app restarts with the new settings. */
export function isStorageMoving(): boolean {
  const recorded = readRecordedLocation(db.$client);
  return recorded !== null && recorded.backend !== storageBackend;
}

function assertWritable(): void {
  if (isStorageMoving()) throw new StorageMoving();
}

/** Every write goes through here, so this is the one place the guard needs to be. */
class GuardedStorage implements Storage {
  private readonly inner: Storage;

  constructor(inner: Storage) {
    this.inner = inner;
  }

  /**
   * Checked again once the bytes have landed. A write that started before the
   * migration recorded the switch may finish after it, and after the final
   * copy pass has looked; failing it here keeps its Image out of the database.
   * One that passes the second check landed before the switch was recorded,
   * so the final pass, which runs after that, is sure to copy it.
   */
  async put(key: string, data: Buffer): Promise<void> {
    assertWritable();
    await this.inner.put(key, data);
    assertWritable();
  }

  async putFile(key: string, path: string): Promise<void> {
    assertWritable();
    await this.inner.putFile(key, path);
    assertWritable();
  }

  get(key: string): Promise<Buffer> {
    return this.inner.get(key);
  }

  open(key: string, range?: ByteRange): Promise<OpenedObject> {
    return this.inner.open(key, range);
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertWritable();
    return this.inner.deletePrefix(prefix);
  }
}

/**
 * Shorter than a request's own timeout: these run before the app serves
 * anything, and a bucket that can't answer inside this doesn't stop it starting.
 */
const STARTUP_TIMEOUT_MS = 10_000;

/**
 * Compares where the library is recorded to be with where this process is
 * configured to look, and throws rather than let the app start against the
 * wrong place. See `decideStartup` for the rules.
 */
async function checkLocation(): Promise<void> {
  const sqlite = db.$client;
  const config = s3Config && { ...s3Config, timeoutMs: STARTUP_TIMEOUT_MS };
  const recorded = readRecordedLocation(sqlite);
  const [{ images }] = await db.select({ images: count() }).from(schema.images);

  const facts: StartupFacts = { configured: storageBackend, recorded, libraryEmpty: images === 0 };
  if (config) facts.marker = await askBucket(() => readLibraryMarker(config));

  if (!recorded && config && images > 0 && facts.marker?.ok && facts.marker.value === null) {
    facts.originals = await askBucket(() => locateOriginals(config));
  }

  const decision = decideStartup(facts);
  if (decision.action === "refuse") throw new Error(`[storage] ${decision.message}`);
  if (decision.warning) console.warn(`[storage] ${decision.warning}`);
  if (decision.action === "start" && decision.warning) return;

  if (decision.action === "adopt") {
    const instanceId = randomUUID();
    if (config) {
      const written = await askBucket(() => writeLibraryMarker(config, instanceId));
      if (!written.ok) return bucketProblem(written);
    }
    recordLocation(sqlite, { backend: decision.backend, instanceId });
    fillImageBackends(sqlite, decision.backend);
    console.log(`[storage] recorded the library as on ${describe(decision.backend)}`);
  }

  if (config) {
    const probed = await askBucket(() => probeAccess(config));
    if (!probed.ok) return bucketProblem(probed);
  }
}

/** One listing of the bucket, rather than a request per Image. */
async function locateOriginals(config: S3Config) {
  const stored = new Set(await listObjectKeys(config, ""));
  const rows = await db.select({ storageKey: schema.images.storageKey }).from(schema.images);

  let inBucket = 0;
  let onDiskOnly = 0;
  for (const { storageKey } of rows) {
    if (stored.has(storageKey)) inBucket++;
    else if (existsSync(join(imagesDir, storageKey))) onDiskOnly++;
  }
  return { total: rows.length, inBucket, onDiskOnly };
}

function describe(backend: Backend): string {
  return backend === "disk" ? "local disk" : `bucket ${s3Config?.bucket}`;
}

function bucketProblem(answer: Extract<BucketAnswer<unknown>, { ok: false }>): void {
  if (answer.kind === "rejected")
    throw new Error(`[storage] ${messages.bucketRejected(answer.detail)}`);
  console.warn(`[storage] ${messages.bucketUnreachable(answer.detail)}`);
}

/** Runs one call against the bucket, sorting any failure for `decideStartup`. */
async function askBucket<T>(call: () => Promise<T>): Promise<BucketAnswer<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, ...classifyBucketError(error) };
  }
}

await checkLocation();

export const storage: Storage = new GuardedStorage(
  s3Config ? new S3Storage(s3Config) : new LocalStorage(),
);

/** Derivatives live beside the original under the Image's id. */
export const storageKeys = {
  original: (id: string, extension: string) => `${id}/original.${extension}`,
  thumb: (id: string) => `${id}/thumb.webp`,
  medium: (id: string) => `${id}/medium.webp`,
  prefix: (id: string) => id,
};

export type Variant = "thumb" | "medium" | "original";
