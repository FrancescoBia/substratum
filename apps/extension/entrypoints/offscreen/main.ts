import { CAPTURE_UPLOAD_ENDPOINT, MAX_VIDEO_BYTES, type CaptureResponse } from "@repo/shared";
import type {
  CaptureMedia,
  CapturePage,
  OffscreenEvent,
  OffscreenMessage,
  RecordingEnd,
  Recovery,
} from "@/lib/messages";

/**
 * The extension's one offscreen document: it records the tab, and it sends
 * every screenshot and recording to the instance. A service worker can do
 * neither — it has no MediaRecorder, and Chrome stops it mid-upload.
 *
 * It stays open once created, which keeps alive the blob: URLs of any capture
 * that failed to upload until the recovery page has offered them.
 */

/** H.264 first, for playback everywhere; VP9 only if Chrome can't record H.264. */
const MIME_TYPES = [
  "video/mp4;codecs=avc1.640034",
  "video/mp4;codecs=avc1.4d0034",
  "video/mp4;codecs=avc1",
  "video/webm;codecs=vp9",
];

const BITS_PER_SECOND = 12_000_000;

/** Stops short of the server's cap, leaving room for the chunk in flight. */
const STOP_AT_BYTES = MAX_VIDEO_BYTES - 4 * 1024 * 1024;

type Recording = {
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
  bytes: number;
  end: RecordingEnd;
  instance: string;
  page: CapturePage;
};

let recording: Recording | null = null;

/**
 * Set from a start request until its recorder is running, so a second start in
 * that window is turned away rather than starting a recorder of its own.
 */
let starting: { stopRequested: boolean } | null = null;

/** Captures that failed to upload, kept for the recovery page. */
const recoveries = new Map<string, Recovery>();

browser.runtime.onMessage.addListener((message: OffscreenMessage, _sender, sendResponse) => {
  if (message?.target !== "offscreen") return;
  switch (message.type) {
    case "recovery":
      sendResponse(recoveries.get(message.id) ?? null);
      return;
    case "record-start":
      void startRecording(message);
      return;
    case "record-stop":
      stopRecording("stopped");
      return;
    case "upload-screenshot":
      void uploadScreenshot(message.dataUrl, message.instance, message.page);
      return;
  }
});

async function startRecording(
  message: Extract<OffscreenMessage, { type: "record-start" }>,
): Promise<void> {
  if (recording || starting) return;
  const start = { stopRequested: false };
  starting = start;

  let stream: MediaStream;
  try {
    // Chrome's tab-capture constraints, which the standard types don't describe.
    // Min and max pinned to the tab's own pixels is what makes it record at
    // native resolution rather than a scaled-down default.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: message.streamId,
          minWidth: message.width,
          maxWidth: message.width,
          minHeight: message.height,
          maxHeight: message.height,
          maxFrameRate: 60,
        },
      } as MediaTrackConstraints,
    });
  } catch {
    starting = null;
    emit({ target: "background", type: "recording-ended", reason: "failed" });
    return;
  }
  starting = null;

  // Stopped before anything was recorded.
  if (start.stopRequested) {
    for (const track of stream.getTracks()) track.stop();
    emit({ target: "background", type: "recording-ended", reason: "stopped" });
    return;
  }

  const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: BITS_PER_SECOND });
  const current: Recording = {
    recorder,
    stream,
    chunks: [],
    bytes: 0,
    end: "stopped",
    instance: message.instance,
    page: message.page,
  };
  recording = current;

  recorder.ondataavailable = (event) => {
    if (event.data.size === 0) return;
    current.chunks.push(event.data);
    current.bytes += event.data.size;
    if (current.bytes >= STOP_AT_BYTES) stopRecording("size-cap");
  };

  recorder.onerror = () => {
    current.end = "failed";
    current.chunks = [];
    stopTracks(current);
  };

  recorder.onstop = () => {
    stopTracks(current);
    if (recording === current) recording = null;
    emit({ target: "background", type: "recording-ended", reason: current.end });
    if (current.end === "failed" || current.chunks.length === 0) return;

    const type = recorder.mimeType.split(";")[0] || "video/mp4";
    const blob = new Blob(current.chunks, { type });
    const extension = type === "video/webm" ? "webm" : "mp4";
    void upload(
      "recording",
      blob,
      `${captureName("Recording", current.page)}.${extension}`,
      current,
    );
  };

  // The captured tab closing ends its track; what was recorded is kept.
  for (const track of stream.getVideoTracks()) {
    track.addEventListener("ended", () => stopRecording("tab-gone"));
  }

  recorder.start(1000);
}

function stopRecording(end: RecordingEnd): void {
  if (starting) {
    starting.stopRequested = true;
    return;
  }
  const current = recording;
  if (!current || current.recorder.state === "inactive") return;
  if (current.end === "stopped") current.end = end;
  current.recorder.stop();
}

function stopTracks(current: Recording): void {
  for (const track of current.stream.getTracks()) track.stop();
}

async function uploadScreenshot(dataUrl: string, instance: string, page: CapturePage) {
  const blob = await (await fetch(dataUrl)).blob();
  await upload("screenshot", blob, `${captureName("Screenshot", page)}.png`, { instance, page });
}

async function upload(
  media: CaptureMedia,
  blob: Blob,
  filename: string,
  { instance, page }: { instance: string; page: CapturePage },
): Promise<void> {
  emit({ target: "background", type: "uploading", media });

  const form = new FormData();
  form.set("sourcePageUrl", page.url);
  form.set("sourcePageTitle", page.title);
  form.set("files", blob, filename);

  const failed = (reason: string) => {
    const recoveryId = crypto.randomUUID();
    recoveries.set(recoveryId, { media, fileUrl: URL.createObjectURL(blob), filename, reason });
    emit({ target: "background", type: "uploaded", media, result: { ok: false, recoveryId } });
  };

  try {
    // Multipart form data keeps this a "simple" request: no CORS preflight.
    const response = await fetch(instance + CAPTURE_UPLOAD_ENDPOINT, {
      method: "POST",
      credentials: "include",
      body: form,
    });
    const body = await readBody(response);
    if (body?.ok) {
      emit({ target: "background", type: "uploaded", media, result: { ok: true } });
      return;
    }
    failed(body && !body.ok ? body.message : whyUploadFailed(response.status));
  } catch {
    failed("Couldn't reach your instance.");
  }
}

/** For an answer that isn't ours to read a message from. */
function whyUploadFailed(status: number): string {
  if (status === 404) {
    return "Your Substratum instance needs updating to save screenshots and recordings.";
  }
  if (status === 413) {
    return "Your instance, or a proxy in front of it, refused a file this large.";
  }
  return `Your instance answered ${status}. If it sits behind a proxy, that is usually where to look.`;
}

/** Null when the answer isn't ours — a proxy's error page, or an older instance's 404. */
async function readBody(response: Response): Promise<CaptureResponse | null> {
  try {
    return (await response.json()) as CaptureResponse;
  } catch {
    return null;
  }
}

/** "Screenshot of example.com 2026-12-03 at 11.53.07" — what a download is called. */
function captureName(kind: string, page: CapturePage): string {
  let host = "";
  try {
    host = new URL(page.url).host;
  } catch {}
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}.${pad(now.getMinutes())}.${pad(now.getSeconds())}`;
  return `${kind}${host ? ` of ${host}` : ""} ${date} at ${time}`;
}

function emit(event: OffscreenEvent): void {
  void browser.runtime.sendMessage(event);
}
