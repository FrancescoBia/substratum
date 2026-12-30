import type { CaptureResponse } from "@repo/shared";

/**
 * How long a capture may work before the answer has to start going out. Chrome
 * stops the extension's worker when a fetch response takes more than 30s to
 * arrive, taking the ✓ or the failure notice with it — and a 95 MB video,
 * downloaded, probed and stored, can take longer than that. Well inside it.
 */
const ANSWER_BY_MS = 10_000;

/**
 * How often a capture that is still working says so, once its answer has
 * started. One space each time: JSON allows any amount of leading whitespace,
 * so the body still parses as the verdict that follows.
 */
const HEARTBEAT_MS = 10_000;

export type Verdict = { body: CaptureResponse; status: number };

/**
 * The verdict as the response, if it is ready within {@link ANSWER_BY_MS};
 * otherwise a 200 that streams whitespace until it is.
 */
export async function answerCapture(
  verdict: Promise<Verdict>,
  cors: Record<string, string>,
): Promise<Response> {
  const early = await Promise.race([
    verdict,
    new Promise<null>((resolve) => setTimeout(resolve, ANSWER_BY_MS, null)),
  ]);
  if (early) return Response.json(early.body, { status: early.status, headers: cors });

  return streamVerdict(verdict, cors);
}

/**
 * A 200 sent now, whose body is whitespace until the verdict is ready and then
 * the verdict itself. The status can no longer tell success from failure, so
 * the extension reads `ok` from the body — which it already did.
 *
 * Nothing between here and the extension may hold the stream back, or the
 * response arrives no sooner than before: `no-transform` keeps compression
 * (react-router-serve's, a CDN's) off it, and `X-Accel-Buffering` keeps nginx
 * from buffering it.
 */
function streamVerdict(verdict: Promise<Verdict>, cors: Record<string, string>): Response {
  const encoder = new TextEncoder();
  let heartbeat: NodeJS.Timeout | undefined;
  let cancelled = false;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(" "));
      heartbeat = setInterval(() => controller.enqueue(encoder.encode(" ")), HEARTBEAT_MS);

      void verdict.then(({ body }) => {
        clearInterval(heartbeat);
        if (cancelled) return;
        controller.enqueue(encoder.encode(JSON.stringify(body)));
        controller.close();
      });
    },
    // The extension went away. The capture carries on and is stored or not as
    // it would have been; there's just no one left to tell.
    cancel() {
      cancelled = true;
      clearInterval(heartbeat);
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

/** A verdict for an error nothing more specific caught. */
export function serverErrorVerdict(error: unknown): Verdict {
  return {
    body: {
      ok: false,
      code: "server-error",
      message: error instanceof Error ? error.message : "Couldn't save that.",
    },
    status: 500,
  };
}
