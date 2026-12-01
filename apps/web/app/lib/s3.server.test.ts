import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, assert, describe, expect, test } from "vitest";
import { ACCEPTED_FORMATS, ACCEPTED_VIDEO_FORMATS, FORMAT_CONTENT_TYPES } from "@repo/shared";
import {
  deleteObjects,
  getObject,
  headObject,
  listObjectKeys,
  LIBRARY_MARKER_KEY,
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
 * The S3 client is hand-rolled SigV4 against a live bucket, which is the one
 * part of this codebase where a wrong answer is silent: a signature that drifts
 * by one byte reads as a bad secret key, and nothing in the e2e suite touches a
 * bucket at all. So these run against a stub that verifies each request the way
 * a real bucket does — by re-deriving the signature from what actually arrived
 * over the wire and comparing it to what the client claimed.
 *
 * That check is the point. It catches canonicalisation drift, a header signed
 * but not sent, a payload hash that doesn't match the body, and any change to
 * path or query encoding, none of which a round-trip test would notice.
 */

const ACCESS_KEY_ID = "AKIAIOSFODNN7EXAMPLE";
const SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

type Recorded = {
  method: string;
  /** Raw target, still percent-encoded, exactly as it arrived. */
  target: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: Buffer;
  /** Null when the signature verified; otherwise why it did not. */
  signatureError: string | null;
};

type Reply = {
  status?: number;
  body?: string | Buffer;
  headers?: Record<string, string>;
  /**
   * Sends the head and `body`, then drops the connection or falls silent rather
   * than finishing — a bucket failing partway through a streamed download.
   */
  cut?: "destroy" | "hang";
};
type Handler = (request: Recorded, index: number) => Reply | "hang" | "destroy";

/**
 * Starts a stub bucket and gives back a config pointed at it plus the log of
 * what it received. Path-style only: a virtual-hosted test would have to resolve
 * `<bucket>.127.0.0.1`, so that mode stays covered by the manual MinIO run.
 */
async function withBucket(
  handler: Handler,
  overrides: Partial<S3Config> = {},
): Promise<{ config: S3Config; received: Recorded[]; server: Server }> {
  const received: Recorded[] = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const target = req.url ?? "/";
      const [path, query = ""] = target.split("?");
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers[name.toLowerCase()] = value;
      }

      const record: Recorded = {
        method: req.method ?? "",
        target,
        path,
        query,
        headers,
        body: Buffer.concat(chunks),
        signatureError: null,
      };
      record.signatureError = verifySignature(record);
      received.push(record);

      const reply = handler(record, received.length - 1);
      if (reply === "hang") return; // never answers; the client's timeout must fire
      if (reply === "destroy") return void req.socket.destroy();

      res.writeHead(reply.status ?? 200, reply.headers ?? {});
      if (reply.cut) {
        res.write(reply.body ?? "");
        // A beat first, so the partial body is on the wire before the drop.
        if (reply.cut === "destroy") setTimeout(() => req.socket.destroy(), 20);
        return;
      }
      res.end(reply.body ?? "");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    server,
    received,
    config: {
      bucket: "library",
      endpoint: `http://127.0.0.1:${port}`,
      region: "us-east-1",
      accessKeyId: ACCESS_KEY_ID,
      secretAccessKey: SECRET_ACCESS_KEY,
      forcePathStyle: true,
      prefix: "",
      // Long enough never to fire by accident, short enough that the one test
      // that wants it fire doesn't hold the suite up for a minute.
      timeoutMs: 5_000,
      ...overrides,
    },
  };
}

const servers: Server[] = [];
afterAll(() => {
  for (const server of servers) server.close();
});

async function bucket(handler: Handler, overrides?: Partial<S3Config>) {
  const started = await withBucket(handler, overrides);
  servers.push(started.server);
  return started;
}

/**
 * Re-derives the request's signature from what arrived, the way a bucket does,
 * and reports the first thing that doesn't line up.
 *
 * Deliberately written from the AWS spec rather than by calling into the client:
 * a verifier that shared the client's helpers would agree with any mistake they
 * made.
 */
function verifySignature(request: Recorded): string | null {
  const authorization = request.headers.authorization;
  if (!authorization) return "no Authorization header";

  const parsed = authorization.match(
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\S+?), SignedHeaders=(\S+?), Signature=([0-9a-f]+)$/,
  );
  if (!parsed) return `malformed Authorization header: ${authorization}`;
  const [, keyId, scope, signedHeaders, claimed] = parsed;

  if (keyId !== ACCESS_KEY_ID) return `wrong access key id: ${keyId}`;

  // The payload hash the client signed has to be the hash of the bytes it sent,
  // or the signature is over a body nobody received.
  const contentSha = request.headers["x-amz-content-sha256"];
  const actualSha = createHash("sha256").update(request.body).digest("hex");
  if (contentSha !== actualSha) {
    return `x-amz-content-sha256 ${contentSha} does not match the body's ${actualSha}`;
  }

  // Every signed header must actually be present: signing a name whose value is
  // missing is the failure mode that reads as a bad secret key.
  const names = signedHeaders.split(";");
  if (!names.includes("host")) return "host was not signed";
  const sorted = [...names].sort();
  if (sorted.join(";") !== signedHeaders) return `SignedHeaders is not sorted: ${signedHeaders}`;

  let canonicalHeaders = "";
  for (const name of names) {
    const value = request.headers[name];
    if (value === undefined) return `signed header "${name}" was not sent`;
    canonicalHeaders += `${name}:${value.trim()}\n`;
  }

  // Query pairs stay percent-encoded and must arrive sorted by encoded name.
  const pairs = request.query === "" ? [] : request.query.split("&");
  const canonicalQuery = [...pairs].sort().join("&");
  if (canonicalQuery !== pairs.join("&")) return `query is not sorted: ${request.query}`;

  const canonicalRequest = [
    request.method,
    request.path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    contentSha,
  ].join("\n");

  const amzDate = request.headers["x-amz-date"];
  if (!amzDate) return "no x-amz-date header";
  if (!/^\d{8}T\d{6}Z$/.test(amzDate)) return `x-amz-date is not ISO8601 basic: ${amzDate}`;
  if (!scope.startsWith(`${amzDate.slice(0, 8)}/`)) {
    return `scope ${scope} disagrees with x-amz-date ${amzDate}`;
  }
  if (!scope.endsWith("/s3/aws4_request")) return `unexpected scope: ${scope}`;

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");

  let key: Buffer | string = `AWS4${SECRET_ACCESS_KEY}`;
  for (const part of scope.split("/")) {
    key = createHmac("sha256", key).update(part, "utf8").digest();
  }
  const expected = createHmac("sha256", key).update(stringToSign, "utf8").digest("hex");

  return expected === claimed
    ? null
    : `signature mismatch over canonical request:\n${canonicalRequest}`;
}

/** Every request the stub saw verified, and there were the expected number. */
function assertAllVerified(received: Recorded[], count: number) {
  expect(received.length, `expected ${count} request(s), saw ${received.length}`).toBe(count);
  for (const request of received) {
    expect(request.signatureError, request.signatureError ?? "").toBe(null);
  }
}

function listing(keys: string[], next?: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${keys
    .map((key) => `<Contents><Key>${key}</Key></Contents>`)
    .join("")}<IsTruncated>${next ? "true" : "false"}</IsTruncated>${
    next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""
  }</ListBucketResult>`;
}

describe("request signing", () => {
  test("a PUT is signed over exactly what it sends", async () => {
    const { config, received } = await bucket(() => ({ status: 200 }));
    const bytes = Buffer.from("not really a jpeg, but bytes all the same");

    await putObject(config, "8f14e45f/original.jpg", bytes);

    assertAllVerified(received, 1);
    expect(received[0].method).toBe("PUT");
    expect(received[0].path).toBe("/library/8f14e45f/original.jpg");
    expect(received[0].body).toStrictEqual(bytes);
  });

  test("keys needing RFC 3986 escapes still verify", async () => {
    const { config, received } = await bucket(() => ({ status: 200 }));

    // Spaces, a plus, non-ASCII, and characters encodeURIComponent leaves alone
    // but the signature does not.
    const key = "ünïcode dir/a+b (1)'2'!.png";
    await putObject(config, key, Buffer.from("x"));

    assertAllVerified(received, 1);
    expect(received[0].path).toBe("/library/%C3%BCn%C3%AFcode%20dir/a%2Bb%20%281%29%272%27%21.png");
    // The slash inside the key stays a path separator; nothing else survives raw.
    assert(!received[0].path.includes("+"));
  });

  test("a listing's query arrives sorted and encoded", async () => {
    const { config, received } = await bucket(() => ({ body: listing([]) }));

    await listObjectKeys(config, "8f14e45f/");

    assertAllVerified(received, 1);
    expect(received[0].query).toBe("list-type=2&prefix=8f14e45f%2F");
  });

  test("content type comes from the key's extension", async () => {
    const seen: string[] = [];
    const { config } = await bucket((request) => {
      seen.push(request.headers["content-type"] ?? "");
      return { status: 200 };
    });

    await putObject(config, "id/original.jpg", Buffer.from("a"));
    await putObject(config, "id/thumb.webp", Buffer.from("b"));
    await putObject(config, "id/original.avif", Buffer.from("c"));
    await putObject(config, "id/mystery.xyz", Buffer.from("d"));

    expect(seen).toStrictEqual([
      "image/jpeg",
      "image/webp",
      "image/avif",
      "application/octet-stream",
    ]);
  });

  test("labels every accepted format the way the app serves it", async () => {
    const seen: string[] = [];
    const { config } = await bucket((request) => {
      seen.push(request.headers["content-type"] ?? "");
      return { status: 200 };
    });

    const formats = [...ACCEPTED_FORMATS, ...ACCEPTED_VIDEO_FORMATS];
    for (const format of formats) {
      await putObject(config, `id/original.${format}`, Buffer.from(format));
    }

    expect(seen).toStrictEqual(formats.map((format) => FORMAT_CONTENT_TYPES[format]));
  });
});

describe("storage scripts", () => {
  /**
   * `scripts/migrate-storage.mjs` and `scripts/check-bucket.mjs` load these
   * modules with plain Node inside the container, where a workspace package is
   * TypeScript under node_modules and Node refuses to strip its types. A script
   * then dies before it starts — and only there, because in a checkout the same
   * import resolves outside node_modules and works. So: builtins, relative
   * files, and plain-JavaScript packages named here.
   */
  const javascriptPackages = new Set(["better-sqlite3"]);
  for (const name of ["migrate-storage.mjs", "check-bucket.mjs"]) {
    test(`${name} imports nothing plain Node cannot load in the container`, async () => {
      const script = fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url));
      const pending = [script];
      const seen = new Set<string>();
      const offending: string[] = [];

      while (pending.length > 0) {
        const file = pending.pop()!;
        if (seen.has(file)) continue;
        seen.add(file);

        const source = await readFile(file, "utf8");
        // `import type` is erased before Node resolves anything, so it can't fail.
        for (const [, specifier] of source.matchAll(
          /^import\s+(?!type\s)[^;]*?from\s+"([^"]+)"/gm,
        )) {
          if (specifier.startsWith("node:")) continue;
          if (javascriptPackages.has(specifier)) continue;
          if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
          else offending.push(`${relative(process.cwd(), file)} imports ${specifier}`);
        }
      }

      expect(offending).toStrictEqual([]);
    });
  }
});

describe("objects", () => {
  test("bytes round-trip unchanged", async () => {
    const stored = Buffer.from([0x00, 0xff, 0x10, 0x89, 0x50, 0x4e, 0x47]);
    const { config, received } = await bucket(() => ({ body: stored }));

    expect(await getObject(config, "id/original.png")).toStrictEqual(stored);
    assertAllVerified(received, 1);
  });

  test("a missing key raises a 404 S3Error, and does not retry", async () => {
    const { config, received } = await bucket(() => ({
      status: 404,
      body: "<Error><Code>NoSuchKey</Code><Message>The key does not exist</Message></Error>",
    }));

    const error = await getObject(config, "gone/original.png").then(
      () => null,
      (e: unknown) => e,
    );

    assert(error instanceof S3Error);
    expect(error.status).toBe(404);
    expect(error.code).toBe("NoSuchKey");
    expect(error.message).toMatch(/key does not exist/);
    // A 404 is the request being wrong, not the bucket being busy.
    expect(received.length).toBe(1);
  });
});

/** A whole-object answer, sized the way S3 always sizes one. */
function whole(body: string): Reply {
  return { status: 200, headers: { "content-length": String(Buffer.byteLength(body)) }, body };
}

describe("streamed reads", () => {
  test("a ranged read signs its Range and says where the body sits", async () => {
    const { config, received } = await bucket(() => ({
      status: 206,
      headers: { "content-range": "bytes 2-5/10" },
      body: "cdef",
    }));

    const opened = await openObject(config, "id/original.mp4", "bytes=2-5");

    expect(received[0].headers.range).toBe("bytes=2-5");
    expect(await new Response(opened.body).text()).toBe("cdef");
    expect(opened.size).toBe(10);
    expect(opened.range).toStrictEqual({ start: 2, end: 5 });
    assertAllVerified(received, 1);
  });

  test("a bucket that answers a range with everything is reported as whole", async () => {
    const { config } = await bucket(() => whole("abcdefghij"));

    const opened = await openObject(config, "id/original.mp4", "bytes=2-5");

    expect(await new Response(opened.body).text()).toBe("abcdefghij");
    expect(opened.size).toBe(10);
    expect(opened.range).toBe(null);
  });

  test("a 503 before the body is retried", async () => {
    const { config, received } = await bucket((_request, index) =>
      index === 0 ? { status: 503 } : whole("bytes"),
    );

    const opened = await openObject(config, "id/original.mp4");
    expect(await new Response(opened.body).text()).toBe("bytes");
    expect(received.length).toBe(2);
  });

  test("an unsatisfiable range is a 416, and is not retried", async () => {
    const { config, received } = await bucket(() => ({
      status: 416,
      body: "<Error><Code>InvalidRange</Code><Message>The requested range is not satisfiable</Message></Error>",
    }));

    const error = await openObject(config, "id/original.mp4", "bytes=100-").then(
      () => null,
      (e: unknown) => e,
    );

    assert(error instanceof S3Error);
    expect(error.status).toBe(416);
    expect(received.length).toBe(1);
  });

  test("a connection dropped mid-body fails the body rather than retrying", async () => {
    // Bytes have already gone to the viewer by then; starting again would send
    // them twice into the same response.
    const { config, received } = await bucket(() => ({
      status: 200,
      headers: { "content-length": "10" },
      body: "abcd",
      cut: "destroy",
    }));

    const opened = await openObject(config, "id/original.mp4");
    await expect(new Response(opened.body).arrayBuffer()).rejects.toThrow();
    expect(received.length).toBe(1);
  });

  test("a bucket that goes quiet mid-body is abandoned", async () => {
    const { config } = await bucket(
      () => ({ status: 200, headers: { "content-length": "10" }, body: "abcd", cut: "hang" }),
      { timeoutMs: 250 },
    );

    const started = Date.now();
    const opened = await openObject(config, "id/original.mp4");
    await expect(new Response(opened.body).arrayBuffer()).rejects.toThrow();
    assert(Date.now() - started < 5_000, "the stalled body should have been abandoned");
  });

  test("a slow reader is not mistaken for a silent bucket", async () => {
    const { config } = await bucket(() => whole("abcdefghij"), { timeoutMs: 100 });

    const opened = await openObject(config, "id/original.mp4");
    // Longer than the budget, spent on this side: the bucket has nothing to do
    // with it, and the body must still arrive whole.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await new Response(opened.body).text()).toBe("abcdefghij");
  });

  test("a HEAD reports the object's size", async () => {
    const { config, received } = await bucket(() => ({
      status: 200,
      headers: { "content-length": "1234" },
    }));

    expect(await headObject(config, "id/original.mp4")).toStrictEqual({ size: 1234 });
    expect(received[0].method).toBe("HEAD");
    assertAllVerified(received, 1);
  });
});

describe("file uploads", () => {
  test("a file goes up whole, sized and signed over its real bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "substratum-s3-"));
    try {
      const path = join(dir, "clip.upload");
      const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, index) => index % 251));
      await writeFile(path, bytes);

      const { config, received } = await bucket(() => ({ status: 200 }));
      await putObjectFromFile(config, "id/original.mp4", path);

      // Sized, not chunked: S3 refuses a chunked PUT outright.
      expect(received[0].headers["content-length"]).toBe(String(bytes.byteLength));
      expect(received[0].headers["transfer-encoding"]).toBe(undefined);
      expect(received[0].headers["content-type"]).toBe("video/mp4");
      expect(received[0].body).toStrictEqual(bytes);
      assertAllVerified(received, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a retry sends the file again from the start", async () => {
    const dir = await mkdtemp(join(tmpdir(), "substratum-s3-"));
    try {
      const path = join(dir, "clip.upload");
      await writeFile(path, "the whole file");

      const { config, received } = await bucket((_request, index) =>
        index === 0 ? { status: 503 } : { status: 200 },
      );
      await putObjectFromFile(config, "id/original.webm", path);

      expect(received[1].body.toString()).toBe("the whole file");
      assertAllVerified(received, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("listing", () => {
  test("follows continuation tokens to the end", async () => {
    const { config, received } = await bucket((_request, index) =>
      index === 0
        ? { body: listing(["id/a.webp", "id/b.webp"], "token-two") }
        : { body: listing(["id/c.webp"]) },
    );

    expect(await listObjectKeys(config, "id/")).toStrictEqual([
      "id/a.webp",
      "id/b.webp",
      "id/c.webp",
    ]);
    assertAllVerified(received, 2);
    assert(!received[0].query.includes("continuation-token"));
    expect(received[1].query).toMatch(/continuation-token=token-two/);
  });

  test("a token on an untruncated page does not send us round again", async () => {
    // Some implementations echo the token on the last page. Following it loops.
    const { config, received } = await bucket(() => ({
      body: `<ListBucketResult><Contents><Key>id/a.webp</Key></Contents><IsTruncated>false</IsTruncated><NextContinuationToken>trap</NextContinuationToken></ListBucketResult>`,
    }));

    expect(await listObjectKeys(config, "id/")).toStrictEqual(["id/a.webp"]);
    expect(received.length).toBe(1);
  });

  test("XML-escaped keys come back as their real names", async () => {
    const { config } = await bucket(() => ({
      body: listing(["id/tom &amp; jerry &lt;1&gt;.webp"]),
    }));

    expect(await listObjectKeys(config, "id/")).toStrictEqual(["id/tom & jerry <1>.webp"]);
  });
});

describe("batch delete", () => {
  test("chunks at S3's limit of 1000 keys", async () => {
    const { config, received } = await bucket(() => ({ body: "<DeleteResult/>" }));
    const keys = Array.from({ length: 1001 }, (_, i) => `id/${i}.webp`);

    await deleteObjects(config, keys);

    assertAllVerified(received, 2);
    const counts = received.map(
      (request) => request.body.toString("utf8").match(/<Object>/g)?.length ?? 0,
    );
    expect(counts).toStrictEqual([1000, 1]);
    expect(received[0].query).toMatch(/^delete=$/);
    // Content-MD5 is still what MinIO and older implementations check.
    for (const request of received) {
      expect(request.headers["content-md5"]).toBe(
        createHash("md5").update(request.body).digest("base64"),
      );
    }
  });

  test("an error inside a quiet result is raised, not ignored", async () => {
    const { config } = await bucket(() => ({
      body: "<DeleteResult><Error><Key>id/a.webp</Key><Code>AccessDenied</Code><Message>Access Denied</Message></Error></DeleteResult>",
    }));

    const error = await deleteObjects(config, ["id/a.webp"]).then(
      () => null,
      (e: unknown) => e,
    );

    assert(error instanceof S3Error);
    expect(error.code).toBe("AccessDenied");
    // The transport said 200; the operation did not succeed, so the error must
    // not claim a success status.
    expect(error.status).toBe(502);
    expect(error.message).toMatch(/Batch delete failed/);
  });
});

describe("retries", () => {
  test("a 503 is retried and then succeeds", async () => {
    const { config, received } = await bucket((_request, index) =>
      index === 0
        ? { status: 503, body: "<Error><Code>SlowDown</Code><Message>slow down</Message></Error>" }
        : { status: 200 },
    );

    await putObject(config, "id/original.jpg", Buffer.from("bytes"));
    assertAllVerified(received, 2);
  });

  test("a 429 is retried", async () => {
    const { config, received } = await bucket((_request, index) =>
      index === 0 ? { status: 429 } : { status: 200 },
    );

    await putObject(config, "id/original.jpg", Buffer.from("bytes"));
    expect(received.length).toBe(2);
  });

  test("a 403 fails immediately rather than burning the budget", async () => {
    const { config, received } = await bucket(() => ({
      status: 403,
      body: "<Error><Code>SignatureDoesNotMatch</Code><Message>computed does not match</Message></Error>",
    }));

    const error = await putObject(config, "id/original.jpg", Buffer.from("x")).then(
      () => null,
      (e: unknown) => e,
    );

    assert(error instanceof S3Error);
    expect(error.code).toBe("SignatureDoesNotMatch");
    expect(received.length).toBe(1);
  });

  test("a persistent 500 reports the bucket's own error after the last attempt", async () => {
    const { config, received } = await bucket(() => ({
      status: 500,
      body: "<Error><Code>InternalError</Code><Message>We encountered an internal error</Message></Error>",
    }));

    const error = await getObject(config, "id/original.jpg").then(
      () => null,
      (e: unknown) => e,
    );

    assert(error instanceof S3Error);
    expect(error.code).toBe("InternalError");
    expect(error.message).toMatch(/internal error/);
    expect(received.length).toBe(3);
  });

  test("a dropped connection is retried", async () => {
    const { config, received } = await bucket((_request, index) =>
      index === 0 ? "destroy" : { status: 200 },
    );

    await putObject(config, "id/original.jpg", Buffer.from("bytes"));
    expect(received.length).toBe(2);
  });

  test("a bucket that accepts and then goes quiet times out rather than hanging", async () => {
    // The regression this guards: without a timeout the first attempt waits on
    // Node's own five-minute floor, so nothing below ever runs.
    const { config, received } = await bucket(
      (_request, index) => (index === 0 ? "hang" : { status: 200 }),
      { timeoutMs: 250 },
    );

    const started = Date.now();
    await putObject(config, "id/original.jpg", Buffer.from("bytes"));

    expect(received.length).toBe(2);
    assert(
      Date.now() - started < 5_000,
      "the stalled attempt should have been abandoned and retried",
    );
  });
});

describe("key prefix", () => {
  test("is applied on the way out and stripped on the way back", async () => {
    const { config, received } = await bucket(
      (request) =>
        request.method === "PUT"
          ? { status: 200 }
          : { body: listing(["instance-a/id/thumb.webp", "instance-a/id/medium.webp"]) },
      { prefix: "instance-a/" },
    );

    await putObject(config, "id/thumb.webp", Buffer.from("x"));
    expect(received[0].path).toBe("/library/instance-a/id/thumb.webp");

    // Callers above this module never see the prefix, in either direction.
    expect(await listObjectKeys(config, "id/")).toStrictEqual(["id/thumb.webp", "id/medium.webp"]);
    expect(received[1].query).toMatch(/prefix=instance-a%2Fid%2F/);
    assertAllVerified(received, 2);
  });
});

describe("library marker", () => {
  test("round-trips the instance ID under the key prefix", async () => {
    let stored: Buffer | null = null;
    const { config, received } = await bucket(
      (request) => {
        if (request.method === "PUT") {
          stored = request.body;
          return { status: 200 };
        }
        return { body: stored ?? "" };
      },
      { prefix: "instance-a/" },
    );

    await writeLibraryMarker(config, "instance-1");
    expect(await readLibraryMarker(config)).toBe("instance-1");
    expect(received[0].path).toBe(`/library/instance-a/${LIBRARY_MARKER_KEY}`);
    assertAllVerified(received, 2);
  });

  test("a bucket without one reads as unclaimed", async () => {
    const { config } = await bucket(() => ({
      status: 404,
      body: "<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>",
    }));

    expect(await readLibraryMarker(config)).toBe(null);
  });

  test("a missing bucket is an error, not an unclaimed bucket", async () => {
    const { config } = await bucket(() => ({
      status: 404,
      body: "<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist.</Message></Error>",
    }));

    const error = await readLibraryMarker(config).then(
      () => null,
      (e: unknown) => e,
    );
    assert(error instanceof S3Error);
    expect(error.code).toBe("NoSuchBucket");
  });

  test("anything else at the marker's key is refused", async () => {
    const { config } = await bucket(() => ({ body: "not json" }));

    const error = await readLibraryMarker(config).then(
      () => null,
      (e: unknown) => e,
    );
    assert(error instanceof S3Error);
    expect(error.code).toBe("InvalidMarker");
  });
});

describe("access probe", () => {
  test("lists, writes and deletes, all under the reserved prefix", async () => {
    const { config, received } = await bucket((request) =>
      request.method === "GET" ? { body: listing([]) } : { body: "<DeleteResult/>" },
    );

    await probeAccess(config);

    expect(received.map((request) => request.method)).toStrictEqual(["GET", "PUT", "POST"]);
    expect(received[0].query).toMatch(/prefix=_substratum%2F/);
    expect(received[1].path).toMatch(/^\/library\/_substratum\/probe-/);
    expect(received[2].body.toString("utf8")).toContain(received[1].path.slice("/library/".length));
    assertAllVerified(received, 3);
  });

  test("a key without write permission fails it", async () => {
    const { config } = await bucket((request) =>
      request.method === "GET"
        ? { body: listing([]) }
        : {
            status: 403,
            body: "<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>",
          },
    );

    await expect(probeAccess(config)).rejects.toMatchObject({ status: 403, code: "AccessDenied" });
  });
});
