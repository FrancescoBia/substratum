import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { S3Config } from "./s3.server";

/**
 * A `.env` in the working directory, for local development only.
 *
 * Under `pnpm dev` this changes nothing: React Router's dev server has already
 * loaded .env into process.env before any of this runs. It is here for what
 * runs under plain Node instead — `pnpm start`, and scripts such as
 * `migrate:storage` — which would otherwise ignore the file the dev server
 * reads.
 *
 * A real environment variable always wins over the file, so this cannot
 * override what docker-compose sets. In the container there is no .env at all.
 *
 * SUBSTRATUM_SKIP_ENV_FILE turns it off, as `envDir` in vite.config.ts does for
 * the dev server. The e2e server sets it, so the suite runs on the defaults it
 * was written for rather than on a developer's own .env.
 */
if (!process.env.SUBSTRATUM_SKIP_ENV_FILE && existsSync(".env")) process.loadEnvFile();

/**
 * All configuration is environment variables with working defaults, so a
 * self-hoster needs no config file. In Docker, SUBSTRATUM_DATA_DIR is
 * /data — the single volume holding the database and the images.
 */
export const dataDir = resolve(process.env.SUBSTRATUM_DATA_DIR ?? "./data");
export const dbPath = join(dataDir, "library.db");
export const imagesDir = join(dataDir, "images");
/** Copies of the database, taken before an upgrade changes it. */
export const snapshotsDir = join(dataDir, "snapshots");
/**
 * Where an upload is spooled while it is checked, before it is stored or thrown
 * away. Inside the data volume rather than the OS temp dir: a container's /tmp
 * may be a small tmpfs that a single video would fill, and sharing a filesystem
 * with `imagesDir` lets local storage take the file with a rename.
 */
export const uploadsTmpDir = join(dataDir, "tmp");

/**
 * Public origin of this instance: published board links, canonical URLs and OG
 * tags are all built from it.
 *
 * SUBSTRATUM_URL pins it, and anything reachable from outside should set it. It
 * is the only answer that survives a reverse proxy, and the only one a visitor
 * cannot influence.
 *
 * Left unset, the origin is read off the request instead — see `instanceUrlFor`.
 * The old fallback guessed `localhost:3000`, which was wrong for every dev
 * server on another port and quietly handed out links to whatever else was
 * listening there.
 */
const configuredUrl = process.env.SUBSTRATUM_URL?.replace(/\/+$/, "") ?? null;

/**
 * The origin to build outward-facing links from, for one request.
 *
 * Without SUBSTRATUM_URL this is a considered guess, not a trusted value: the
 * headers it reads are visitor-controlled when the app is exposed directly. That
 * is tolerable because the result is only ever used to build links back to this
 * instance, and it is exactly why the env var exists.
 */
export function instanceUrlFor(request: Request): string {
  if (configuredUrl) return configuredUrl;

  const url = new URL(request.url);

  // A TLS-terminating proxy leaves the app speaking plain HTTP on an internal
  // address, so where it says what it forwarded, that beats what we can see.
  const protocol = firstHeaderValue(request, "X-Forwarded-Proto") ?? url.protocol.slice(0, -1);
  const host = firstHeaderValue(request, "X-Forwarded-Host") ?? url.host;
  if (protocol !== "http" && protocol !== "https") return url.origin;

  try {
    // Parsing before returning is the guard: `origin` normalises the pair and
    // rejects anything that is not a plain scheme and authority.
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return url.origin;
  }
}

/** Forwarded headers accumulate a comma-separated list; the client's is first. */
function firstHeaderValue(request: Request, name: string): string | null {
  const raw = request.headers.get(name);
  if (!raw) return null;
  return raw.split(",")[0].trim() || null;
}

/**
 * The only extension allowed to make credentialed calls to the API. Defaults to
 * the Chrome Web Store listing's ID, which unpacked builds share through the
 * manifest's `key` (apps/extension/wxt.config.ts). Override it only for a fork
 * built with a different key.
 */
export const extensionId =
  process.env.SUBSTRATUM_EXTENSION_ID || "ddccplpcigefckbilighclpnaacpaodn";

/**
 * Whether a capture may download from this machine or the network around it.
 * Off, because the address comes from whatever page the owner is on.
 */
export const allowInternalAddresses = booleanFromEnv("SUBSTRATUM_ALLOW_INTERNAL_ADDRESSES", false);

/** How long a trashed Image stays recoverable before it is purged for good. */
export const trashRetentionDays = numberFromEnv("SUBSTRATUM_TRASH_RETENTION_DAYS", 30);

/** How often the purge sweep runs. Lowered in tests so the sweep is observable. */
export const trashPurgeIntervalMs = numberFromEnv(
  "SUBSTRATUM_TRASH_PURGE_INTERVAL_MS",
  6 * 60 * 60 * 1000,
);

function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  // Number("") is 0, which for the Trash would mean purging it straight away.
  if (!raw) return fallback;

  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/**
 * S3-compatible object storage — R2, B2, MinIO. Off unless
 * S3_BUCKET names a bucket, so an instance that configures nothing
 * keeps its images on local disk in the data volume exactly as before.
 *
 * A half-configured bucket throws rather than falling back: quietly writing to
 * local disk because one variable was misspelled is how an operator ends up
 * with images split across two backends and nothing anywhere saying so.
 */
export const s3Config: S3Config | null = loadS3Config();

function loadS3Config(): S3Config | null {
  const bucket = process.env.S3_BUCKET?.trim();
  if (!bucket) return null;

  const endpoint = requiredEnv("S3_ENDPOINT").replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(
      `S3_ENDPOINT must be a URL including the scheme, got ${JSON.stringify(endpoint)}`,
    );
  }
  // Parsing alone is not the check: anything with a colon in it parses, so
  // `localhost:9000` — the shape a MinIO operator reaches for first — comes back
  // as a URL whose scheme is "localhost:" and whose host is empty. Left
  // unchecked it boots happily and fails at the first upload with `fetch
  // failed`, which is exactly the quiet misconfiguration this guard exists to
  // prevent. Same test `instanceUrlFor` applies above.
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `S3_ENDPOINT must be an http(s) URL, got ${JSON.stringify(endpoint)} — did you mean "https://${endpoint}"?`,
    );
  }

  // A prefix is always a directory-ish thing, so it is normalised here rather
  // than leaving every caller to guess whose job the slash is. Trimmed like
  // every other variable here: a stray space would otherwise become a literal
  // part of every key in the bucket.
  const prefix = process.env.S3_PREFIX?.trim().replace(/^\/+|\/+$/g, "") ?? "";

  return {
    bucket,
    endpoint,
    // R2 wants "auto"; MinIO and most others are content with us-east-1.
    region: process.env.S3_REGION?.trim() || "us-east-1",
    accessKeyId: requiredEnv("S3_ACCESS_KEY_ID"),
    secretAccessKey: requiredEnv("S3_SECRET_ACCESS_KEY"),
    // Path-style addressing is what R2, B2 and MinIO all accept. AWS S3 proper
    // dropped it for buckets created after 2020, which is what turning this off
    // is for.
    forcePathStyle: booleanFromEnv("S3_FORCE_PATH_STYLE", true),
    prefix: prefix ? `${prefix}/` : "",
  };
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required when S3_BUCKET is set.`);
  return value;
}

function booleanFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new Error(`${name} must be true or false, got ${JSON.stringify(raw)}`);
}

mkdirSync(dataDir, { recursive: true });

/**
 * Cookie signing secret. Generated into the data directory on first run rather
 * than demanded from the operator — one less thing to configure, and it
 * survives restarts because it lives in the volume.
 */
function loadOrCreateSecret(): string {
  if (process.env.SUBSTRATUM_SECRET) return process.env.SUBSTRATUM_SECRET;

  const secretPath = join(dataDir, "secret.key");
  if (existsSync(secretPath)) return readFileSync(secretPath, "utf8").trim();

  const secret = randomBytes(32).toString("hex");
  writeFileSync(secretPath, secret, { mode: 0o600 });
  return secret;
}

export const cookieSecret = loadOrCreateSecret();
