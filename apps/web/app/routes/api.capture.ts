import { rm } from "node:fs/promises";
import type { CaptureResponse } from "@repo/shared";
import { getOwnerFromSession } from "~/auth/session.server";
import { answerCapture, serverErrorVerdict, type Verdict } from "~/lib/capture-verdict.server";
import { allowInternalAddresses } from "~/lib/config.server";
import { extensionCorsHeaders, isOtherExtension } from "~/lib/cors.server";
import { ingestFile } from "~/lib/ingest.server";
import { downloadSource } from "~/lib/source-download.server";
import { spoolPath } from "~/lib/upload.server";
import type { Route } from "./+types/api.capture";

/**
 * Capture from the extension, of an image or a video. The extension sends only
 * URLs — this server fetches the bytes, which is what keeps the extension's
 * permissions minimal enough to avoid the "read your data on all websites"
 * warning.
 *
 * Synchronous by design: the verdict is the extension's success signal, so it
 * is not sent until the Image is actually stored. A slow capture still answers
 * within ten seconds, but with only a status line and whitespace until
 * the verdict is ready — see `answerCapture`.
 */
export async function action({ request }: Route.ActionArgs) {
  if (isOtherExtension(request)) return new Response(null, { status: 403 });

  const headers = extensionCorsHeaders(request);

  const respond = (body: CaptureResponse, status = 200) => Response.json(body, { status, headers });

  const owner = await getOwnerFromSession(request);
  if (!owner) {
    return respond(
      { ok: false, code: "unauthenticated", message: "Sign in to your Substratum instance first." },
      401,
    );
  }

  const form = await request.formData();
  const sourceImageUrl = form.get("sourceImageUrl");
  const sourcePageUrl = form.get("sourcePageUrl");
  const sourcePageTitle = form.get("sourcePageTitle");

  if (
    typeof sourceImageUrl !== "string" ||
    typeof sourcePageUrl !== "string" ||
    typeof sourcePageTitle !== "string" ||
    !sourceImageUrl
  ) {
    return respond({ ok: false, code: "invalid-request", message: "Missing capture fields." }, 400);
  }

  return answerCapture(capture({ sourceImageUrl, sourcePageUrl, sourcePageTitle }), headers);
}

/** Downloads, ingests and cleans up. Never rejects: every outcome is a verdict. */
async function capture(source: {
  sourceImageUrl: string;
  sourcePageUrl: string;
  sourcePageTitle: string;
}): Promise<Verdict> {
  const path = spoolPath();
  try {
    const downloaded = await downloadSource(source.sourceImageUrl, source.sourcePageUrl, path, {
      allowInternal: allowInternalAddresses,
    });
    if (!downloaded.ok) {
      return { body: downloaded, status: 422 };
    }

    // A failure at any step stores nothing, so there's no partial state to undo.
    const result = await ingestFile(path, downloaded.size, { source });
    if (!result.ok) {
      return { body: { ok: false, code: result.code, message: result.message }, status: 422 };
    }
    return { body: { ok: true, imageId: result.id }, status: 200 };
  } catch (error) {
    return serverErrorVerdict(error);
  } finally {
    await rm(path, { force: true });
  }
}
