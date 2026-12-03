import type { CaptureResponse } from "@repo/shared";

/**
 * Messages between the popup, the background worker and the offscreen
 * document that records and uploads. Only the background worker talks to the
 * offscreen document, and only the offscreen document holds capture bytes.
 */

export type CaptureMedia = "screenshot" | "recording";

/** The page a capture shows, saved as its source. */
export type CapturePage = { url: string; title: string };

/** Popup → background. */
export type PopupMessage =
  | { type: "status" }
  | { type: "screenshot"; tabId: number; windowId: number }
  | { type: "record-start"; tabId: number }
  | { type: "record-stop" };

export type PopupStatus = { recording: boolean; paired: boolean };

/** Background → offscreen. */
export type OffscreenMessage =
  | {
      target: "offscreen";
      type: "record-start";
      streamId: string;
      width: number;
      height: number;
      instance: string;
      page: CapturePage;
    }
  | { target: "offscreen"; type: "record-stop" }
  | {
      target: "offscreen";
      type: "upload-screenshot";
      dataUrl: string;
      instance: string;
      page: CapturePage;
    };

/** Offscreen → background. */
export type OffscreenEvent =
  | { target: "background"; type: "uploading"; media: CaptureMedia }
  | {
      target: "background";
      type: "uploaded";
      media: CaptureMedia;
      result: UploadResult;
    }
  | { target: "background"; type: "recording-ended"; reason: RecordingEnd };

/**
 * How an upload went. A failed one carries a blob: URL for the file, which the
 * offscreen document keeps alive so the recovery page can offer it.
 */
export type UploadResult =
  | { ok: true }
  | {
      ok: false;
      response: Extract<CaptureResponse, { ok: false }> | null;
      status: number | null;
      fileUrl: string;
      filename: string;
    };

/** Why a recording stopped, when it wasn't the Owner who stopped it. */
export type RecordingEnd = "stopped" | "size-cap" | "tab-gone" | "failed";
