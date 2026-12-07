import { buffer } from "node:stream/consumers";
import { unzipSync } from "fflate";
import { describe, expect, test, vi } from "vitest";
import { createZipStream, type ExportEntry, type OpenOriginal } from "./export-archive.server";

const entries = (count: number): ExportEntry[] =>
  Array.from({ length: count }, (_, i) => ({ name: `images/${i}.png`, key: `${i}/original` }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A bucket that takes `latency` to answer each open. An original counts as in
 * flight from the moment it is asked for until its body has been read to the
 * end or cancelled.
 */
function fakeStorage({
  latency = 10,
  missing = new Set<string>(),
  failing = new Set<string>(),
} = {}) {
  let inFlight = 0;
  let peak = 0;
  const opened: string[] = [];
  const released: string[] = [];

  const open: OpenOriginal = async (key) => {
    opened.push(key);
    inFlight++;
    peak = Math.max(peak, inFlight);
    const release = () => {
      inFlight--;
      released.push(key);
    };

    await sleep(latency);
    if (missing.has(key)) {
      release();
      return null;
    }
    if (failing.has(key)) {
      release();
      throw new Error(`Bucket refused ${key}`);
    }

    let sent = false;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.close();
          release();
          return;
        }
        sent = true;
        controller.enqueue(new TextEncoder().encode(`bytes of ${key}`));
      },
      cancel: release,
    });
  };

  return {
    open,
    opened,
    released,
    get peak() {
      return peak;
    },
    get inFlight() {
      return inFlight;
    },
  };
}

const unzip = async (stream: NodeJS.ReadableStream) => unzipSync(await buffer(stream));
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("createZipStream", () => {
  test("keeps the read-ahead window full, but never wider", async () => {
    const store = fakeStorage();

    await unzip(createZipStream({}, entries(20), store.open, 4));

    expect(store.peak).toBe(4);
    expect(store.inFlight).toBe(0);
  });

  test("overlapping reads is several times faster than one at a time", async () => {
    const time = async (readAhead: number) => {
      const started = performance.now();
      await unzip(createZipStream({}, entries(12), fakeStorage({ latency: 40 }).open, readAhead));
      return performance.now() - started;
    };

    const sequential = await time(1);
    const overlapped = await time(6);

    expect(overlapped).toBeLessThan(sequential / 3);
  });

  test("writes entries in manifest order even when later reads answer first", async () => {
    const store = fakeStorage();
    const open: OpenOriginal = async (key) => {
      // The first original is the slowest to arrive.
      if (key === "0/original") await sleep(50);
      return store.open(key);
    };

    const zip = createZipStream({ images: 5 }, entries(5), open);
    const files = await unzip(zip);

    expect(Object.keys(files)).toEqual(["manifest.json", ...entries(5).map((entry) => entry.name)]);
    expect(text(files["images/0.png"])).toBe("bytes of 0/original");
    expect(JSON.parse(text(files["manifest.json"]))).toEqual({ images: 5 });
  });

  test("skips a missing original and carries on", async () => {
    const store = fakeStorage({ missing: new Set(["1/original"]) });

    const files = await unzip(createZipStream({}, entries(3), store.open));

    expect(Object.keys(files)).toEqual(["manifest.json", "images/0.png", "images/2.png"]);
  });

  test("a failed read fails the download and releases every open original", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = fakeStorage({ failing: new Set(["2/original"]) });

    const zip = createZipStream({}, entries(20), store.open, 4);

    await expect(buffer(zip)).rejects.toThrow("Bucket refused 2/original");
    // Reads already in flight when it stopped land after the rejection.
    await sleep(50);
    expect(store.inFlight).toBe(0);
    // It stopped asking: nothing past the window that was open at the failure.
    expect(store.opened.length).toBeLessThanOrEqual(2 + 4);
  });

  test("an abandoned download stops reading and releases every open original", async () => {
    const store = fakeStorage();
    const zip = createZipStream({}, entries(20), store.open, 4);

    // Read a little, as a client would before going away.
    await new Promise((resolve) => zip.once("data", resolve));
    zip.destroy();

    await sleep(50);
    expect(store.inFlight).toBe(0);
    expect(store.opened.length).toBeLessThan(20);
  });
});
