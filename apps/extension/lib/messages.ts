/**
 * Messages between the popup, the background worker and the offscreen
 * document that records and uploads. Only the offscreen document holds capture
 * bytes; the background worker drives it, and the recovery page asks it for a
 * capture that failed to upload.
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
    }
  | { target: "offscreen"; type: "recovery"; id: string };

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
 * How an upload went. A failed one is kept by the offscreen document under
 * `recoveryId`, for the recovery page to ask for — the page is handed only
 * the id, never the file's URL or the reason, so nothing it shows comes from
 * its own address.
 */
export type UploadResult = { ok: true } | { ok: false; recoveryId: string };

/** A capture that couldn't be uploaded, as the recovery page offers it. */
export type Recovery = {
  media: CaptureMedia;
  /** A blob: URL the offscreen document keeps alive. */
  fileUrl: string;
  filename: string;
  reason: string;
};

/** Why a recording stopped, when it wasn't the Owner who stopped it. */
export type RecordingEnd = "stopped" | "size-cap" | "tab-gone" | "failed";
