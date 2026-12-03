/**
 * Screenshots and recordings of the visible tab (beta), as the background
 * worker runs them. The offscreen document does the recording and every upload;
 * this decides what to capture, keeps the one recording's state, and turns the
 * offscreen document's events into badges, notices and recovery tabs.
 */

import { isBetaOn } from "./beta";
import { flashBadge, notify, setRecordingBadge, startWorking } from "./feedback";
import { getInstanceUrl, hasPermission } from "./instance";
import type {
  CaptureMedia,
  OffscreenEvent,
  OffscreenMessage,
  PopupStatus,
  RecordingEnd,
  UploadResult,
} from "./messages";

const RECORDING_KEY = "recording";

/** Bundle path WXT gives entrypoints/offscreen/index.html. */
const OFFSCREEN = "offscreen.html";

/** Bundle path WXT gives entrypoints/recover/index.html. */
const RECOVER = "recover.html";

/** Used when the tab's own size can't be read. */
const FALLBACK_SIZE = { width: 1920, height: 1080 };

export async function captureStatus(): Promise<PopupStatus> {
  const instance = await getInstanceUrl();
  return {
    recording: await isRecording(),
    paired: !!instance && (await hasPermission(instance)),
  };
}

export async function takeScreenshot(tabId: number, windowId: number): Promise<void> {
  if (!(await isBetaOn())) return;
  const instance = await readyInstance();
  if (!instance) return;

  const tab = await browser.tabs.get(tabId);
  let dataUrl: string;
  try {
    dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
  } catch {
    notify("Substratum can't screenshot this page", "Chrome doesn't let extensions capture it.");
    return;
  }

  await sendToOffscreen({
    target: "offscreen",
    type: "upload-screenshot",
    dataUrl,
    instance,
    page: { url: tab.url ?? "", title: tab.title ?? "" },
  });
}

export async function startRecording(tabId: number): Promise<void> {
  if (!(await isBetaOn()) || (await isRecording())) return;
  const instance = await readyInstance();
  if (!instance) return;

  let streamId: string;
  try {
    // Has to come straight after the Owner invoked the extension on this tab.
    streamId = await browser.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch {
    notify("Substratum can't record this page", "Chrome doesn't let extensions capture it.");
    return;
  }

  const tab = await browser.tabs.get(tabId);
  const size = await tabPixels(tabId);

  await browser.storage.session.set({ [RECORDING_KEY]: { tabId } });
  setRecordingBadge(true);

  await sendToOffscreen({
    target: "offscreen",
    type: "record-start",
    streamId,
    ...size,
    instance,
    page: { url: tab.url ?? "", title: tab.title ?? "" },
  });
}

export async function stopRecording(): Promise<void> {
  if (!(await isRecording())) return;
  await sendToOffscreen({ target: "offscreen", type: "record-stop" });
}

export async function toggleRecording(tabId: number): Promise<void> {
  await ((await isRecording()) ? stopRecording() : startRecording(tabId));
}

/** Called on every worker start, so the badge survives the worker being stopped. */
export async function restoreRecordingBadge(): Promise<void> {
  setRecordingBadge(await isRecording());
}

const finishing: Array<(text: string, color: string) => void> = [];

export function handleOffscreenEvent(event: OffscreenEvent): void {
  switch (event.type) {
    case "recording-ended":
      void browser.storage.session.remove(RECORDING_KEY);
      setRecordingBadge(false);
      reportRecordingEnd(event.reason);
      return;
    case "uploading":
      finishing.push(startWorking());
      return;
    case "uploaded": {
      const done = finishing.shift() ?? flashBadge;
      if (event.result.ok) {
        done("✓", "#16a34a");
        return;
      }
      done("!", "#dc2626");
      void openRecovery(event.media, event.result);
      return;
    }
  }
}

function reportRecordingEnd(reason: RecordingEnd): void {
  if (reason === "size-cap") {
    notify(
      "Recording stopped at its limit",
      "Recordings stop at about a minute, so they fit your instance's 95 MB limit. It's being saved now.",
    );
  } else if (reason === "failed") {
    notify("Recording failed", "Chrome couldn't record this tab, so nothing was saved.");
  }
}

/** A failed upload opens a tab that explains why and offers the file instead. */
async function openRecovery(media: CaptureMedia, result: Extract<UploadResult, { ok: false }>) {
  const params = new URLSearchParams({
    media,
    file: result.fileUrl,
    name: result.filename,
    reason: whyUploadFailed(result),
  });
  await browser.tabs.create({ url: `${browser.runtime.getURL(`/${RECOVER}`)}?${params}` });
}

function whyUploadFailed(result: Extract<UploadResult, { ok: false }>): string {
  if (result.response) return result.response.message;
  if (result.status === 404) {
    return "Your Substratum instance needs updating to save screenshots and recordings.";
  }
  if (result.status === 413) {
    return "Your instance, or a proxy in front of it, refused a file this large.";
  }
  if (result.status === null) return "Couldn't reach your instance.";
  return `Your instance answered ${result.status}. If it sits behind a proxy, that is usually where to look.`;
}

async function isRecording(): Promise<boolean> {
  const stored = await browser.storage.session.get(RECORDING_KEY);
  return !!stored[RECORDING_KEY];
}

async function readyInstance(): Promise<string | null> {
  const instance = await getInstanceUrl();
  if (!instance) {
    notify("Substratum isn't set up", "Open the extension's options and add your instance URL.");
    return null;
  }
  if (!(await hasPermission(instance))) {
    notify("Substratum needs permission", "Re-pair your instance in the extension's options.");
    return null;
  }
  return instance;
}

/** The tab's viewport in device pixels, even-sized as H.264 requires. */
async function tabPixels(tabId: number): Promise<{ width: number; height: number }> {
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: () => ({
        width: Math.round(window.innerWidth * window.devicePixelRatio),
        height: Math.round(window.innerHeight * window.devicePixelRatio),
      }),
    });
    const size = injection?.result as { width: number; height: number } | undefined;
    if (!size?.width || !size.height) return FALLBACK_SIZE;
    return { width: size.width - (size.width % 2), height: size.height - (size.height % 2) };
  } catch {
    return FALLBACK_SIZE;
  }
}

let creating: Promise<void> | null = null;

async function sendToOffscreen(message: OffscreenMessage): Promise<void> {
  await ensureOffscreen();
  await browser.runtime.sendMessage(message);
}

async function ensureOffscreen(): Promise<void> {
  const existing = await browser.runtime.getContexts({
    contextTypes: [browser.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (existing.length > 0) return;

  creating ??= browser.offscreen
    .createDocument({
      url: OFFSCREEN,
      reasons: [browser.offscreen.Reason.USER_MEDIA, browser.offscreen.Reason.BLOBS],
      justification: "Records the tab and uploads screenshots and recordings to Substratum.",
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}
