import type { APIResponse } from "@playwright/test";
import { createBoard, resetLibrary, uploadImages } from "./helpers";
import { expect, test } from "./test";

function expectSecurityHeaders(response: APIResponse) {
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("default-src 'self'");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("same-origin");
}

test("pages, published boards, images and the API all carry the headers", async ({
  browser,
  request,
}) => {
  await resetLibrary(request);
  await uploadImages(request, 1);
  const boardId = await createBoard(request, "Headers");
  const [, imageId] = (await (await request.get("/")).text()).match(/\/img\/([0-9a-f-]{36})\//)!;
  await request.post(`/image/${imageId}`, { form: { intent: "toggle-board", boardId } });
  const published = await request.post("/boards", { form: { intent: "publish", boardId } });
  const { slug } = (await published.json()) as { slug: string };

  for (const path of ["/", "/trash", "/api/session", "/export", "/trash.data"]) {
    expectSecurityHeaders(await request.get(path));
  }

  const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    for (const [path, status] of [
      ["/login", 200],
      [`/board/${slug}`, 200],
      [`/img/${imageId}/thumb`, 200],
      [`/img/${imageId}/original`, 200],
      ["/img/missing/thumb", 404],
      ["/no-such-page", 404],
    ] as const) {
      const response = await stranger.request.get(path);
      expect(response.status(), path).toBe(status);
      expectSecurityHeaders(response);
    }
  } finally {
    await stranger.close();
  }
});

test("inline scripts run only with the nonce made for that response", async ({ request }) => {
  const nonces = [];
  for (let load = 0; load < 2; load++) {
    const response = await request.get("/");
    const policy = response.headers()["content-security-policy"];
    const nonce = policy.match(/script-src 'self' 'nonce-([^']+)'/)?.[1];
    expect(nonce).toBeTruthy();
    nonces.push(nonce);

    const scripts = (await response.text()).match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
});
