import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { ZipArchive } from "archiver";

export type ExportEntry = { name: string; key: string };

/**
 * Opens one original for the archive, or resolves null when it is genuinely
 * gone. Any other failure rejects, and aborts the export.
 */
export type OpenOriginal = (key: string) => Promise<ReadableStream<Uint8Array> | null>;

/**
 * How many originals are open at once. Against a bucket each open is a round
 * trip, so overlapping them is most of an export's speed: on R2, 8 took an
 * export from about 100 ms an image to about 20. On local disk it costs a few
 * file descriptors. A count rather than a byte budget, because an
 * open body that the archive hasn't reached yet holds a stream buffer, not the
 * file: backpressure stops it there however large the original is.
 */
export const READ_AHEAD = 8;

/**
 * Streams a zip of `manifest` (as `manifest.json`) followed by every entry, in
 * order.
 *
 * Streaming rather than buffering is the whole point: a collection built over
 * years is measured in gigabytes, and building that in memory would take down a
 * small instance. Up to `readAhead` originals are open at a time, and the next
 * is opened only once the archive has finished reading one, so how far reads
 * run ahead is tied to how fast the download drains, not to how fast storage
 * answers.
 */
export function createZipStream(
  manifest: unknown,
  entries: ExportEntry[],
  open: OpenOriginal,
  readAhead = READ_AHEAD,
): Readable {
  const archive = new ZipArchive({
    // Images are already compressed; recompressing them costs CPU and saves
    // almost nothing. The manifest is small enough that it doesn't matter.
    zlib: { level: 0 },
  });

  // The caller turns this into a response body and handles the error there. This
  // listener only guarantees there is always one: an `error` with no listener at
  // all takes the process down, and the loop below can destroy the stream before
  // the caller has had a chance to attach.
  archive.on("error", () => {});

  archive.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" });

  let stopped = false;
  // Opened but not yet drained by the archive. Released if the export stops.
  const live = new Set<Readable>();
  const queue: Array<Promise<Readable | null>> = [];
  let next = 0;

  const openNext = () => {
    if (stopped || next >= entries.length) return;
    const entry = entries[next++];
    const opening = open(entry.key).then((body) => {
      if (!body) return null;
      // The cast bridges the DOM and Node typings of the same runtime class.
      const source = Readable.fromWeb(body as NodeReadableStream<Uint8Array>);
      // A read that lands after the export has stopped is released at once,
      // rather than left holding a connection nobody will read.
      if (stopped) source.destroy();
      else live.add(source);
      return source;
    });
    // Awaited in order below; this only keeps a read that fails after the
    // export has stopped from surfacing as an unhandled rejection.
    opening.catch(() => {});
    queue.push(opening);
  };

  const stop = () => {
    stopped = true;
    for (const source of live) source.destroy();
    live.clear();
  };

  // A download abandoned partway closes the archive, which then never reads the
  // source in progress — so everything open is released rather than waited on
  // for ever. `finished` then rejects, and the export ends below.
  archive.once("close", stop);

  void (async () => {
    try {
      for (let i = 0; i < readAhead; i++) openNext();

      for (const entry of entries) {
        const source = await queue.shift();
        if (stopped) throw new Error("Export stopped.");

        if (source) {
          archive.append(source, { name: entry.name });
          try {
            await finished(source);
          } finally {
            live.delete(source);
          }
        }

        openNext();
      }

      await archive.finalize();
    } catch (error) {
      stop();
      // The backend stopped answering partway through. Finalising here would
      // hand the Owner a zip whose manifest lists images the archive does not
      // contain, and the only sign of it would be a line in the container log.
      //
      // `destroy` rather than `abort`: abort shuts the queue down and ends the
      // stream cleanly, which is the same silently-short download by another
      // route. Destroying with an error fails the transfer instead — and since
      // a zip's central directory is only written at finalize, what arrived is
      // not a readable archive either. Both say the same thing, which is: run it
      // again.
      console.error("[export] aborted:", error);
      archive.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  })();

  return archive as unknown as Readable;
}
