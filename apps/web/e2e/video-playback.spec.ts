import type { APIRequestContext, Page, Route } from "@playwright/test";
import { createBoard, png, resetLibrary, tileImages, uploadFile, video } from "./helpers";
import { expect, test } from "./test";

/**
 * How videos show up once stored: marked in every grid, playing on hover, and
 * playing in the viewer — for the Owner and for a visitor to a published board.
 *
 * Clips here are VP9 WebM: Playwright's Chromium is built without the
 * proprietary H.264 decoder, so an MP4 would load but never play.
 */

test.beforeEach(async ({ request }) => {
  await resetLibrary(request);
});

function webm() {
  return video("webm", ["-c:v", "libvpx-vp9", "-deadline", "realtime"]);
}

async function uploadVideo(request: APIRequestContext, name = "clip.webm") {
  await uploadFile(request, { name, mimeType: "video/webm", buffer: await webm() });
}

/** Ids whose original was requested — the clip itself, not its poster. */
function watchOriginals(page: Page): string[] {
  const seen: string[] = [];
  page.on("request", (request) => {
    const id = request.url().match(/\/img\/([^/]+)\/original/)?.[1];
    if (id) seen.push(id);
  });
  return seen;
}

/** Keeps every original waiting until the returned function is called, then hands it to `finish`. */
async function holdOriginals(page: Page, finish: (route: Route) => Promise<void>) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/original", async (route) => {
    await released;
    await finish(route);
  });
  return release;
}

function isPlaying(page: Page) {
  return page
    .getByTestId("tile-video")
    .evaluate((node: HTMLVideoElement) => !node.paused && node.currentTime > 0);
}

test("a video tile says it is one, and how long it runs", async ({ page, request }) => {
  await uploadVideo(request);
  await uploadFile(request, {
    name: "still.png",
    mimeType: "image/png",
    buffer: await png(400, 300, [40, 90, 160]),
  });

  await page.goto("/");

  await expect(page.getByTestId("view-subtitle")).toHaveText("1 Image, 1 Video");
  await expect(page.getByTestId("tile-link").filter({ hasText: "0:02" })).toHaveCount(1);
});

test("hovering a tile plays it, leaving stops it, and nothing else is fetched", async ({
  page,
  request,
}) => {
  await uploadVideo(request, "first.webm");
  await uploadVideo(request, "second.webm");
  const originals = watchOriginals(page);

  await page.goto("/");
  await expect(tileImages(page)).toHaveCount(2);
  // A grid of videos costs its posters, and nothing more, until a hover.
  expect(originals).toEqual([]);

  const tile = page.getByTestId("tile-link").first();
  await tile.hover();
  await expect(page.getByTestId("tile-video")).toHaveCount(1);
  await expect.poll(() => isPlaying(page)).toBe(true);
  expect(new Set(originals).size).toBe(1);

  await page.mouse.move(0, 0);
  await expect(page.getByTestId("tile-video")).toHaveCount(0);
});

test("a preview that is slow to load shows a spinner until it plays", async ({ page, request }) => {
  await uploadVideo(request);
  const release = await holdOriginals(page, (route) => route.continue());

  await page.goto("/");
  const tile = page.getByTestId("tile-link").first();
  const spinner = tile.getByTestId("tile-video-loading");
  await tile.hover();
  await expect(spinner).toBeVisible();

  await page.mouse.move(0, 0);
  await expect(spinner).toHaveCount(0);

  await tile.hover();
  await expect(spinner).toBeVisible();
  release();
  await expect.poll(() => isPlaying(page)).toBe(true);
  await expect(spinner).toHaveCount(0);
});

test("a preview that can't load stops its spinner", async ({ page, request }) => {
  await uploadVideo(request);
  const release = await holdOriginals(page, (route) => route.abort());

  await page.goto("/");
  const tile = page.getByTestId("tile-link").first();
  await tile.hover();
  await expect(tile.getByTestId("tile-video-loading")).toBeVisible();
  release();
  await expect(tile.getByTestId("tile-video-loading")).toHaveCount(0);
});

test("a reader who asked for less motion keeps the poster", async ({ page, request }) => {
  await uploadVideo(request);
  await page.emulateMedia({ reducedMotion: "reduce" });

  await page.goto("/");
  await page.getByTestId("tile-link").first().hover();

  // Give a hover every chance to have started something.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("tile-video")).toHaveCount(0);
});

const playerOf = (page: Page) => page.getByTestId("lightbox-video");
const timeOf = (page: Page) =>
  playerOf(page).evaluate((node: HTMLVideoElement) => node.currentTime);
const isPaused = (page: Page) => playerOf(page).evaluate((node: HTMLVideoElement) => node.paused);

test("the viewer plays a video muted and looping, with controls outside it", async ({
  page,
  request,
}) => {
  await uploadVideo(request);

  await page.goto("/");
  await page.getByTestId("tile-link").first().click();

  const player = playerOf(page);
  await expect(player).toBeVisible();
  const state = await player.evaluate((node: HTMLVideoElement) => ({
    muted: node.muted,
    loop: node.loop,
    controls: node.controls,
    poster: node.getAttribute("poster"),
  }));
  expect(state).toMatchObject({ muted: true, loop: true, controls: false });
  expect(state.poster).toMatch(/\/medium$/);
  await expect.poll(() => timeOf(page)).toBeGreaterThan(0);

  const controls = page.getByTestId("video-controls");
  await expect(controls).toBeVisible();
  const [frame, bar] = [await player.boundingBox(), await controls.boundingBox()];
  expect(bar!.y).toBeGreaterThanOrEqual(frame!.y + frame!.height);
  await expect(page.getByTestId("video-time")).toHaveText(/^0:0\d \/ 0:02$/);

  // Never an original in an <img>: that is a video file, not a picture.
  await expect(page.getByTestId("lightbox").locator("img[srcset*='original']")).toHaveCount(0);
});

test("the viewer's controls pause, seek, unmute and go fullscreen", async ({ page, request }) => {
  await uploadVideo(request);
  await page.goto("/");
  await page.getByTestId("tile-link").first().click();
  await expect.poll(() => timeOf(page)).toBeGreaterThan(0);

  const play = page.getByTestId("video-play");
  await expect(play).toHaveAccessibleName("Pause");
  await play.click();
  await expect(play).toHaveAccessibleName("Play");
  expect(await isPaused(page)).toBe(true);

  const timeline = page.getByTestId("video-timeline");
  const box = (await timeline.boundingBox())!;
  await timeline.click({ position: { x: box.width * 0.75, y: box.height / 2 } });
  await expect.poll(() => timeOf(page)).toBeCloseTo(1.5, 0);
  await expect(page.getByTestId("video-time")).toHaveText("0:01 / 0:02");

  await page.keyboard.press("m");
  await expect(page.getByTestId("video-mute")).toHaveAccessibleName("Mute");
  expect(await playerOf(page).evaluate((node: HTMLVideoElement) => node.muted)).toBe(false);

  // The whole viewer, so the controls come along.
  const fullscreenId = () =>
    page.evaluate(() => (document.fullscreenElement as HTMLElement | null)?.dataset.testid);
  await page.getByTestId("video-fullscreen").click();
  await expect.poll(fullscreenId).toBe("lightbox");
  await expect(page.getByTestId("video-controls")).toBeInViewport();
  await expect(page.getByTestId("lightbox-close")).toBeHidden();
  await page.keyboard.press("f");
  await expect.poll(fullscreenId).toBeUndefined();
  await expect(page.getByTestId("lightbox-close")).toBeVisible();
});

test("a video that fails to load says so, and can be tried again", async ({ page, request }) => {
  await uploadVideo(request);
  await page.goto("/");
  await page.route(/\/original$/, (route) => route.abort());
  await page.getByTestId("tile-link").first().click();
  await expect(page.getByTestId("video-error")).toBeVisible();

  await page.unroute(/\/original$/);
  await page.getByTestId("video-retry").click();
  await expect(page.getByTestId("video-controls")).toBeVisible();
  await expect.poll(() => timeOf(page)).toBeGreaterThan(0);
});

test("with less motion asked for, the viewer waits to be played and stops at the end", async ({
  page,
  request,
}) => {
  await uploadVideo(request);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByTestId("tile-link").first().click();

  const play = page.getByTestId("video-play");
  await expect(play).toHaveAccessibleName("Play");
  expect(await isPaused(page)).toBe(true);
  await play.click();
  await expect(play).toHaveAccessibleName("Replay");
  await play.click();
  await expect(play).toHaveAccessibleName("Pause");
});

test("triage keeps its own keys after the video's controls are used", async ({ page, request }) => {
  await uploadVideo(request, "first.webm");
  await uploadVideo(request, "second.webm");
  await page.goto("/triage");
  await expect(page.locator("html")).toHaveAttribute("data-triage-keys", "true");

  const play = page.getByTestId("video-play");
  await expect(play).toHaveAccessibleName("Pause");
  await page.keyboard.press("k");
  await expect(play).toHaveAccessibleName("Play");
  await page.getByTestId("video-timeline").click();
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");

  await page.keyboard.press("s");
  await expect(page.getByTestId("triage-position")).toHaveText("2 of 2");
});

test("a visitor to a published board sees videos play", async ({ browser, request }) => {
  await uploadVideo(request);
  const html = await (await request.get("/")).text();
  const id = html.match(/\/img\/([0-9a-f-]{36})\//)?.[1];
  if (!id) throw new Error("could not find the uploaded video");

  const boardId = await createBoard(request, "motion");
  await request.post(`/image/${id}`, { form: { intent: "toggle-board", boardId } });
  const { slug } = (await (
    await request.post("/boards", { form: { intent: "publish", boardId } })
  ).json()) as { slug: string };

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(`/board/${slug}`);

    await expect(page.getByTestId("view-subtitle")).toHaveText("1 Video");
    await expect(page.getByTestId("tile-link").filter({ hasText: "0:02" })).toHaveCount(1);

    await page.getByTestId("tile-link").hover();
    await expect.poll(() => isPlaying(page)).toBe(true);

    await page.getByTestId("tile-link").click();
    await expect(page.getByTestId("lightbox-video")).toBeVisible();
    await expect(page.getByTestId("video-controls")).toBeVisible();
    expect(await playerOf(page).evaluate((node: HTMLVideoElement) => node.controls)).toBe(false);
  } finally {
    await context.close();
  }
});
