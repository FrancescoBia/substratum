import { readdir } from "node:fs/promises";
import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { CAPTURE_UPLOAD_ENDPOINT, type CaptureResponse } from "@repo/shared";
import { unzipSync } from "fflate";
import { mp4, png, resetLibrary } from "./helpers";
import type { Manifest } from "~/lib/export.server";

/**
 * What the extension's screenshot and recording send, without the extension:
 * the bytes themselves, with the page they show.
 */

test.beforeEach(async ({ request }) => {
  await resetLibrary(request);
});

async function send(
  request: APIRequestContext,
  multipart: Record<string, string | { name: string; mimeType: string; buffer: Buffer }>,
) {
  const response = await request.post(CAPTURE_UPLOAD_ENDPOINT, { multipart, timeout: 60_000 });
  return { status: response.status(), body: (await response.json()) as CaptureResponse };
}

async function manifest(request: APIRequestContext): Promise<Manifest> {
  const files = unzipSync(new Uint8Array(await (await request.get("/export")).body()));
  return JSON.parse(new TextDecoder().decode(files["manifest.json"])) as Manifest;
}

async function expectSpoolEmpty() {
  const left = await readdir(".playwright-data/tmp").catch(() => []);
  expect(left).toEqual([]);
}

test("a screenshot is stored as an image, with the page it shows", async ({ request }) => {
  const { status, body } = await send(request, {
    files: {
      name: "Screenshot.png",
      mimeType: "image/png",
      buffer: await png(400, 300, [1, 2, 3]),
    },
    sourcePageUrl: "https://example.com/pricing",
    sourcePageTitle: "Pricing",
  });
  expect(body).toMatchObject({ ok: true });
  expect(status).toBe(200);

  const { images } = await manifest(request);
  expect(images).toHaveLength(1);
  expect(images[0]).toMatchObject({
    kind: "image",
    format: "png",
    source: { imageUrl: "", pageUrl: "https://example.com/pricing", pageTitle: "Pricing" },
  });
  await expectSpoolEmpty();
});

test("a recording is stored as a video, with the page it shows", async ({ request }) => {
  const { body } = await send(request, {
    files: { name: "Recording.mp4", mimeType: "video/mp4", buffer: await mp4() },
    sourcePageUrl: "https://example.com/",
    sourcePageTitle: "Home",
  });
  expect(body).toMatchObject({ ok: true });

  const { images } = await manifest(request);
  expect(images[0]).toMatchObject({
    kind: "video",
    format: "mp4",
    source: { pageUrl: "https://example.com/", pageTitle: "Home" },
  });
  await expectSpoolEmpty();
});

test("a capture without its page is refused and nothing is stored", async ({ request }) => {
  const { status, body } = await send(request, {
    files: { name: "Screenshot.png", mimeType: "image/png", buffer: await png(10, 10, [1, 2, 3]) },
  });
  expect(status).toBe(400);
  expect(body).toMatchObject({ ok: false, code: "invalid-request" });

  expect((await manifest(request)).images).toHaveLength(0);
  await expectSpoolEmpty();
});

test("a file that isn't media is refused", async ({ request }) => {
  const { status, body } = await send(request, {
    files: { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    sourcePageUrl: "https://example.com/",
    sourcePageTitle: "Home",
  });
  expect(status).toBe(422);
  expect(body).toMatchObject({ ok: false });
  await expectSpoolEmpty();
});

test("a signed-out request is refused", async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const response = await context.request.post(CAPTURE_UPLOAD_ENDPOINT, {
    multipart: {
      files: { name: "a.png", mimeType: "image/png", buffer: await png(10, 10, [1, 2, 3]) },
      sourcePageUrl: "https://example.com/",
    },
  });
  expect(response.status()).toBe(401);
  expect(await response.json()).toMatchObject({ ok: false, code: "unauthenticated" });
  await context.close();
});
