import type { CaptureResponse } from "@repo/shared";
import { getOwnerFromSession } from "~/auth/session.server";
import { answerCapture, serverErrorVerdict, type Verdict } from "~/lib/capture-verdict.server";
import { extensionCorsHeaders, isOtherExtension } from "~/lib/cors.server";
import { ingestFile } from "~/lib/ingest.server";
import {
  discardSpooled,
  receiveUpload,
  UploadUnreadable,
  type ReceivedUpload,
} from "~/lib/upload.server";
import type { Route } from "./+types/api.capture.upload";

/**
 * A screenshot or recording the extension made of a page, sent as bytes —
 * unlike `api/capture`, there is no URL for the server to fetch it from. Lands
 * in the Stream like any capture, with the page as its source.
 *
 * Multipart form data is a "simple" CORS request, so this needs no preflight
 * either. The verdict is answered the same way as a URL capture's.
 */
export async function action({ request }: Route.ActionArgs) {
  if (isOtherExtension(request)) return new Response(null, { status: 403 });

  const headers = extensionCorsHeaders(request);
  const respond = (body: CaptureResponse, status: number) =>
    Response.json(body, { status, headers });

  const owner = await getOwnerFromSession(request);
  if (!owner) {
    return respond(
      { ok: false, code: "unauthenticated", message: "Sign in to your Substratum instance first." },
      401,
    );
  }

  let upload: ReceivedUpload;
  try {
    upload = await receiveUpload(request);
  } catch (error) {
    if (error instanceof UploadUnreadable) {
      return respond({ ok: false, code: "invalid-request", message: error.message }, 400);
    }
    throw error;
  }

  const sourcePageUrl = upload.fields.get("sourcePageUrl");
  const sourcePageTitle = upload.fields.get("sourcePageTitle") ?? "";
  const [file, ...extra] = upload.files;

  if (!file || extra.length > 0 || !sourcePageUrl) {
    await discardSpooled(upload.files);
    return respond(
      { ok: false, code: "invalid-request", message: "Send one file and the page it shows." },
      400,
    );
  }

  return answerCapture(ingest(upload, sourcePageUrl, sourcePageTitle), headers);
}

/** Ingests the one file and cleans up. Never rejects: every outcome is a verdict. */
async function ingest(
  upload: ReceivedUpload,
  sourcePageUrl: string,
  sourcePageTitle: string,
): Promise<Verdict> {
  const [file] = upload.files;
  try {
    const result = await ingestFile(file.path, file.size, {
      source: { sourceImageUrl: null, sourcePageUrl, sourcePageTitle },
      filename: file.name,
    });
    if (!result.ok) {
      return { body: { ok: false, code: result.code, message: result.message }, status: 422 };
    }
    return { body: { ok: true, imageId: result.id }, status: 200 };
  } catch (error) {
    return serverErrorVerdict(error);
  } finally {
    await discardSpooled(upload.files);
  }
}
