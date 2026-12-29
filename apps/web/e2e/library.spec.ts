import type { Page } from "@playwright/test";
import {
  boardLink,
  captureImage,
  createBoard,
  detailsPanel,
  dropFiles,
  hydrated,
  mp4,
  openDetails,
  openViewer,
  png,
  resetLibrary,
  saveDetails,
  tileImages,
  closeDetailsAndViewer,
  uploadFile,
  uploadImages,
  visibleImageIds,
} from "./helpers";
import { expect, test } from "./test";

// One instance and one database are shared, so each test clears the library
// first — otherwise counts depend on which tests ran before.
test.beforeEach(async ({ request }) => {
  await resetLibrary(request);
});

test.describe("Stream and upload", () => {
  test("an empty instance explains both ways in", async ({ page }) => {
    await page.goto("/");
    const empty = page.getByTestId("empty-state");
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("Your Stream is empty");
    await expect(empty).toContainText("Drag images or videos anywhere");
    await expect(page.getByTestId("stream-link")).toBeVisible();
  });

  test("uploaded images appear in the grid", async ({ page, request }) => {
    await uploadImages(request, 3);
    await page.goto("/");

    await expect(page.getByTestId("view-subtitle")).toHaveText("3 Images");
    await expect(tileImages(page)).toHaveCount(3);

    // Thumbnails must be served, not broken — a 404 would still render an <img>.
    const loaded = await page
      .getByTestId("tile-image")
      .first()
      .evaluate((node) => {
        const image = node as HTMLImageElement;
        return image.complete && image.naturalWidth > 0;
      });
    expect(loaded).toBe(true);
  });

  test("switches between flat and mosaic layouts and remembers the choice", async ({
    page,
    request,
  }) => {
    // More images than the widest breakpoint has columns (5), so that a
    // column-first fill would demonstrably put tile 2 underneath tile 1.
    await uploadImages(request, 6);
    const boardId = await createBoard(request, "Layout test");
    await page.goto("/");

    const layoutButton = page.getByTestId("layout-button");
    await expect(layoutButton).toHaveAccessibleName("Grid type: Grid");
    await expect(page.getByTestId("image-grid")).toHaveAttribute("data-layout", "flat");

    // File an image so the same preference can be checked in a Board view.
    await openDetails(page);
    await page.getByTestId("lightbox").getByTestId("board-checkbox").first().click();
    await saveDetails(page);
    await closeDetailsAndViewer(page);

    await layoutButton.click();
    await expect(layoutButton).toHaveAccessibleName("Grid type: Mosaic");
    await expect(page.getByTestId("image-grid")).toHaveAttribute("data-layout", "mosaic");

    // Remembered on the server, so the very first paint is already the mosaic
    // rather than the flat grid swapping over after hydration.
    await expect
      .poll(async () => (await request.get("/")).text())
      .toContain('data-layout="mosaic"');

    // The regression this guards: the mosaic used to be CSS multi-column, which
    // fills a whole column before starting the next, so tile 2 rendered *below*
    // tile 1. No class assertion can see that — only geometry can.
    const tiles = page.getByTestId("tile");
    const firstTile = await tiles.nth(0).boundingBox();
    const secondTile = await tiles.nth(1).boundingBox();
    if (!firstTile || !secondTile) throw new Error("mosaic tiles have no layout box");
    expect(secondTile.x).toBeGreaterThan(firstTile.x + firstTile.width / 2);
    expect(Math.abs(secondTile.y - firstTile.y)).toBeLessThan(2);

    // And the mosaic's actual promise: a tile is as tall as its own proportions
    // rather than cropped to the flat grid's uniform square.
    const thumbnail = tileImages(page).first();
    const declared = await thumbnail.evaluate((node) => {
      const image = node as HTMLImageElement;
      return Number(image.getAttribute("height")) / Number(image.getAttribute("width"));
    });
    const thumbnailBox = await thumbnail.boundingBox();
    if (!thumbnailBox) throw new Error("mosaic thumbnail has no layout box");
    expect(thumbnailBox.height / thumbnailBox.width).toBeCloseTo(declared, 1);

    await page.goto(`/boards/${boardId}`);
    await expect(page.getByTestId("image-grid")).toHaveAttribute("data-layout", "mosaic");
    await hydrated(page);

    // A Board sets the same preference from the same header button.
    await layoutButton.click();
    await expect(layoutButton).toHaveAccessibleName("Grid type: Grid");
    await expect(page.getByTestId("image-grid")).toHaveAttribute("data-layout", "flat");
  });

  test("dropping files on the page uploads them", async ({ page }) => {
    await page.goto("/");
    const before = (await visibleImageIds(page)).length;

    const buffer = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "dropped.png", base64: buffer.toString("base64") }]);

    await expect(tileImages(page)).toHaveCount(before + 1);
  });

  // The drop path used to report nothing when a file was rejected: its errors
  // went to a fetcher the Stream never read. They now surface on the progress
  // card, which is the only place an import speaks from.
  test("the progress card names the files that failed", async ({ page }) => {
    await page.goto("/");

    const good = await png(400, 300, [80, 160, 120]);
    // The declared type gets it past the dropzone's image filter; ingest reads
    // the actual bytes and rejects it.
    const bad = Buffer.from("not an image at all");

    await dropFiles(page, [
      { name: "good.png", base64: good.toString("base64") },
      { name: "broken.png", base64: bad.toString("base64") },
    ]);

    const card = page.getByTestId("upload-progress");
    await expect(card).toContainText("1 uploaded, 1 failed");
    await expect(card).toContainText("broken.png");

    await expect(tileImages(page)).toHaveCount(1);

    await card.getByTestId("upload-dismiss").click();
    await expect(card).toBeHidden();
  });
});

test.describe("Detail panel", () => {
  test("opens beside the image, with no source for an upload", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByTestId("lightbox");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("asset-source")).toHaveValue("");
    // Both params, because the panel is a column inside the viewer rather than
    // a surface that replaces it.
    await expect(page).toHaveURL(/\?.*view=/);
    await expect(page).toHaveURL(/\?.*image=/);
    // No preview of its own at this width — the viewer is already showing it.
    await expect(panel.getByTestId("asset-preview")).toBeHidden();
  });

  test("is never opened by the viewer on its own, and takes the viewer's captions' place", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 2);
    await page.goto("/");
    await openViewer(page);

    // Looking is not editing: opening the viewer brings no panel with it.
    await expect(page).not.toHaveURL(/image=/);
    const viewer = page.getByTestId("lightbox");
    const details = viewer.getByTestId("lightbox-edit");
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("1 / 2");
    const facts = viewer.getByTestId("lightbox-facts");
    await expect(facts).toContainText("PNG");

    await details.click();
    await expect(page).toHaveURL(/image=/);
    await expect(detailsPanel(page)).toBeVisible();

    // The panel describes the Image now, so the viewer's captions, the Edit
    // control and the viewer's own close all go.
    await expect(details).toBeHidden();
    await expect(viewer.getByTestId("lightbox-position")).toBeHidden();
    await expect(facts).toBeHidden();
    await expect(viewer.getByTestId("lightbox-close")).toBeHidden();

    // Closing the panel brings them back, leaving the viewer up.
    await detailsPanel(page).getByTestId("asset-cancel").click();
    await expect(page).not.toHaveURL(/image=/);
    await expect(page).toHaveURL(/view=/);
    await expect(details).toBeVisible();
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("1 / 2");
  });

  test("holds the viewer on the image it is editing", async ({ page, request }) => {
    await uploadImages(request, 2);
    await page.goto("/");
    const ids = await visibleImageIds(page);
    await openDetails(page);

    await page.keyboard.press("ArrowRight");

    await expect(page).toHaveURL(new RegExp(`view=${ids[0]}`));
    await expect(page).toHaveURL(new RegExp(`image=${ids[0]}`));
    await expect(page.getByTestId("lightbox-next")).toBeHidden();
  });

  test("asks before closing with unsaved changes, and can discard them", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = detailsPanel(page);
    const name = panel.getByTestId("asset-name");
    await name.fill("Not kept");

    // Closing the panel is held back to ask, and keeping on editing keeps
    // the draft.
    await page.keyboard.press("Escape");
    const confirm = page.getByTestId("discard-dialog");
    await expect(confirm).toBeVisible();
    await confirm.getByTestId("discard-cancel").click();
    await expect(confirm).toBeHidden();
    await expect(name).toHaveValue("Not kept");

    // Cancel asks too, and discarding from the prompt closes the panel with
    // nothing written.
    await panel.getByTestId("asset-cancel").click();
    await confirm.getByTestId("discard-confirm").click();
    await expect(page).not.toHaveURL(/image=/);
    await page.getByTestId("lightbox-edit").click();
    await expect(detailsPanel(page).getByTestId("asset-name")).toHaveValue("");
  });

  test("Cancel closes the panel straight away when nothing has changed", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    await detailsPanel(page).getByTestId("asset-cancel").click();
    await expect(page.getByTestId("discard-dialog")).toBeHidden();
    await expect(page).not.toHaveURL(/image=/);
    await expect(page).toHaveURL(/view=/);
  });

  test("naming an image shows the name everywhere it is rendered", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByTestId("lightbox");
    // An uploaded Image has no source page title to fall back to.
    const name = panel.getByTestId("asset-name");
    await expect(name).toHaveAttribute("placeholder", "Untitled");
    await expect(name).toHaveValue("");
    await name.fill("Brutalist stairwell");
    await saveDetails(page);

    // The viewer's title, which comes back once the panel is closed…
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toBeHidden();
    const title = page.getByTestId("lightbox-title");
    await expect(title).toBeVisible();
    await expect(title).toHaveText("Brutalist stairwell");

    // …and the tile in the grid.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("lightbox")).toBeHidden();
    await expect(page.getByTestId("tile-link")).toHaveAccessibleName("Brutalist stairwell");

    // And it survives a reload, so it was written rather than only held in state.
    await page.reload();
    await openDetails(page);
    await expect(page.getByTestId("lightbox").getByTestId("asset-name")).toHaveValue(
      "Brutalist stairwell",
    );
  });

  test("clearing the name falls back to the source page title", async ({
    page,
    request,
    baseURL,
  }) => {
    await captureImage(request, baseURL!, {
      sourcePageTitle: "Concrete Monthly",
      sourcePageUrl: "https://example.invalid/concrete",
    });

    await page.goto("/");
    await openDetails(page);

    const panel = page.getByTestId("lightbox");
    const name = panel.getByTestId("asset-name");
    await expect(name).toHaveAttribute("placeholder", "Concrete Monthly");
    await name.fill("My own name");
    await saveDetails(page);
    await expect(panel.getByTestId("asset-name-fallback")).toBeHidden();

    await name.fill("");
    await saveDetails(page);
    // The captured title stands in again, and was never overwritten.
    await expect(panel.getByTestId("asset-name-fallback")).toHaveText(
      "Falling back to the source page title.",
    );
    await closeDetailsAndViewer(page);
    await expect(page.getByTestId("tile-link")).toHaveAccessibleName("Concrete Monthly");
  });

  test("a source page url can be added to an upload and is validated", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByTestId("lightbox");
    const url = panel.getByTestId("asset-source");
    const error = panel.getByTestId("asset-source-error");

    // Rejected when it isn't an address, and the field says so rather than
    // silently dropping the edit.
    await url.fill("not a url");
    await url.blur();
    await expect(error).toHaveText("Enter a web address, like example.com/page.");
    // Saving is refused too: no link to open appeared.
    await panel.getByTestId("asset-save").click();
    await expect(error).toBeVisible();
    await expect(panel.getByTestId("asset-source-link")).toBeHidden();

    // The scheme is optional: a bare address is stored as https.
    await url.fill("example.invalid/found-here");
    await saveDetails(page);
    await expect(panel.getByTestId("asset-source-link")).toHaveAttribute(
      "href",
      "https://example.invalid/found-here",
    );
  });

  test.skip("tagging from the panel updates the sidebar", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByTestId("lightbox");
    await panel.getByTestId("asset-tag-input").fill("Editorial Layout");
    await panel.getByTestId("asset-tag-input").press("Enter");
    await saveDetails(page);

    // Normalized to lowercase and hyphenated on the way in.
    await expect(panel.getByTestId("asset-tag")).toHaveText("editorial-layout ×");

    // The panel is a modal, so everything behind it is aria-hidden — the
    // sidebar is only reachable by role once it's closed.
    await closeDetailsAndViewer(page);
    await expect(
      page.getByTestId("tag-link").filter({ hasText: "editorial-layout" }),
    ).toBeVisible();
  });

  test("assigning a board updates its sidebar count and view", async ({ page, request }) => {
    await uploadImages(request, 2);
    await createBoard(request, "Dark UI");
    await page.goto("/");

    await openDetails(page);
    const panel = page.getByTestId("lightbox");
    const darkUi = panel.getByTestId("board-checkbox").first();
    await darkUi.click();
    await saveDetails(page);
    await expect(darkUi).toBeChecked();
    await closeDetailsAndViewer(page);

    const darkUiLink = boardLink(page, "Dark UI");
    await expect(darkUiLink).toContainText("1");

    await darkUiLink.click();
    await expect(page.getByTestId("view-title")).toHaveText("Dark UI");
    await expect(tileImages(page)).toHaveCount(1);
  });

  test("number keys tick boards, and need Alt while typing", async ({ page, request }) => {
    await uploadImages(request, 1);
    await createBoard(request, "Dark UI");
    await page.goto("/");

    await openDetails(page);
    const panel = detailsPanel(page);
    const darkUi = panel.getByTestId("board-checkbox").first();
    const hint = panel.getByTestId("board-shortcut").first();

    await expect(hint).toHaveText("1");
    await page.keyboard.press("1");
    await expect(darkUi).toBeChecked();

    const note = panel.getByTestId("asset-note");
    await note.fill("1");
    await expect(darkUi).toBeChecked();
    await expect(hint).toHaveText(/^(⌥|Alt)1$/);

    await note.press("Alt+Digit1");
    await expect(darkUi).not.toBeChecked();
    await expect(note).toHaveValue("1");
  });

  // The router applies an animated navigation only once the browser is ready to
  // animate, overwriting whatever loaded in between with what it had before.
  test("a trashed image stays gone when the browser is slow to animate", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 2);
    await page.addInitScript(() => {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (update) =>
        start(async () => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          await (update as () => Promise<void>)();
        });
    });
    await page.goto("/");

    await openDetails(page);
    const trashed = page.waitForResponse((response) => response.request().method() === "POST");
    await page.getByTestId("lightbox").getByTestId("asset-trash").click();
    await trashed;
    // It leaves at first either way, so give it time to come back.
    await page.waitForTimeout(1000);

    await expect(page.getByTestId("lightbox")).toBeHidden();
    await expect(tileImages(page)).toHaveCount(1);
  });

  test("trashing removes it from the Stream and it can be restored", async ({ page, request }) => {
    await uploadImages(request, 2);
    await page.goto("/");

    await openDetails(page);
    await page.getByTestId("lightbox").getByTestId("asset-trash").click();

    await expect(tileImages(page)).toHaveCount(1);

    await page.getByTestId("settings-button").click();
    await page.getByTestId("open-trash-link").click();
    await expect(page.getByTestId("view-title")).toHaveText("Trash");
    await page.getByTestId("trash-tile").first().hover();
    await page.getByTestId("trash-restore").first().click();

    await page.getByTestId("stream-link").click();
    await expect(tileImages(page)).toHaveCount(2);
  });
});

test.describe("Full-size view", () => {
  const pngUpload = (buffer: Buffer) => ({ name: "image.png", mimeType: "image/png", buffer });

  const setMorphDuration = (page: Page, duration: string) =>
    page.evaluate(
      (value) => document.documentElement.style.setProperty("--lightbox-duration", value),
      duration,
    );

  const isMorphing = (page: Page) =>
    page.evaluate(() => document.documentElement.matches(":active-view-transition"));

  test("a tile opens the image over the grid and arrows walk it", async ({ page, request }) => {
    await uploadImages(request, 3);
    await page.goto("/");
    const ids = await visibleImageIds(page);

    await page.getByTestId("tile-link").first().click();
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[0]}`));

    const viewer = page.getByTestId("lightbox");
    await expect(viewer.getByTestId("lightbox-image")).toHaveAttribute(
      "src",
      `/img/${ids[0]}/medium`,
    );
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("1 / 3");
    // The grid is still there underneath, ready for the tile to morph back to.
    await expect(tileImages(page)).toHaveCount(3);

    // Stepping moves `?view=`, which no loader reads. If a route ever forgets
    // its `shouldRevalidate`, walking the grid re-fetches it on every keypress.
    const loaderFetches: string[] = [];
    page.on("request", (request) => {
      const kind = request.resourceType();
      if (kind === "fetch" || kind === "xhr" || kind === "document") {
        loaderFetches.push(request.url());
      }
    });

    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[1]}`));
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("2 / 3");
    expect(loaderFetches).toEqual([]);

    // Stepping stops at either end rather than wrapping round.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[0]}`));
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("1 / 3");
    await expect(viewer.getByTestId("lightbox-previous")).toBeDisabled();
    await expect(viewer.getByTestId("lightbox-next")).toBeEnabled();

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[2]}`));
    await expect(viewer.getByTestId("lightbox-position")).toHaveText("3 / 3");
    await expect(viewer.getByTestId("lightbox-next")).toBeDisabled();

    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(page).not.toHaveURL(/view=/);
  });

  for (const { kind, file } of [
    { kind: "an image", file: async () => pngUpload(await png(900, 600, [48, 110, 180])) },
    {
      kind: "a video",
      file: async () => ({ name: "clip.mp4", mimeType: "video/mp4", buffer: await mp4() }),
    },
  ]) {
    test(`a click while ${kind} is still expanding doesn't close it`, async ({ page, request }) => {
      await uploadFile(request, await file());
      await page.goto("/");
      await hydrated(page);
      // Slow enough that the click is certain to land during the transition.
      await setMorphDuration(page, "1500ms");

      await page.getByTestId("tile-link").click();
      const { width, height } = page.viewportSize()!;
      const middle = { x: width / 2, y: height / 2 };
      await expect(page.getByTestId("lightbox")).toBeAttached();
      await expect.poll(() => isMorphing(page)).toBe(true);
      await page.mouse.click(middle.x, middle.y);

      await expect.poll(() => isMorphing(page)).toBe(false);
      await expect(page.getByTestId("lightbox")).toBeVisible();
      await expect(page).toHaveURL(/view=/);

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("lightbox")).toBeHidden();
    });
  }

  test("a slow double-click on a tile leaves it open, and a click on the surround closes it", async ({
    page,
    request,
  }) => {
    await uploadFile(request, pngUpload(await png(600, 900, [48, 110, 180])));
    await page.goto("/");
    await hydrated(page);
    // Over before the second click, which then lands on the surround.
    await setMorphDuration(page, "1ms");

    const tile = (await page.getByTestId("tile-link").boundingBox())!;
    const point = { x: tile.x + 10, y: tile.y + tile.height / 2 };
    await page.mouse.click(point.x, point.y);
    await expect(page.getByTestId("lightbox")).toBeVisible();
    await expect.poll(() => isMorphing(page)).toBe(false);
    const image = (await page.getByTestId("lightbox-image").boundingBox())!;
    expect(point.x).toBeLessThan(image.x);

    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(300);
    await expect(page.getByTestId("lightbox")).toBeVisible();
    await expect(page).toHaveURL(/view=/);

    await page.mouse.click(point.x, point.y);
    await expect(page.getByTestId("lightbox")).toBeHidden();
    await expect(page).not.toHaveURL(/view=/);
  });

  test("the page takes clicks while the viewer is still closing", async ({ page, request }) => {
    await uploadImages(request, 2);
    await page.goto("/");
    await hydrated(page);
    const button = (await page.getByTestId("layout-button").boundingBox())!;

    await openViewer(page);
    await expect.poll(() => isMorphing(page)).toBe(false);
    // Slow enough that the click is certain to land during the transition.
    await setMorphDuration(page, "1500ms");
    await page.keyboard.press("Escape");
    await expect.poll(() => isMorphing(page)).toBe(true);

    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await expect(page.getByTestId("image-grid")).toHaveAttribute("data-layout", "mosaic");
    expect(await isMorphing(page)).toBe(true);
  });

  test("a double-click on the surround closes it without opening the tile behind", async ({
    page,
    request,
  }) => {
    await uploadFile(request, pngUpload(await png(600, 900, [48, 110, 180])));
    await page.goto("/");
    await hydrated(page);
    const tile = (await page.getByTestId("tile-link").boundingBox())!;
    const point = { x: tile.x + 10, y: tile.y + tile.height / 2 };

    await openViewer(page);
    await expect.poll(() => isMorphing(page)).toBe(false);
    await setMorphDuration(page, "1500ms");
    await page.mouse.click(point.x, point.y);
    await expect.poll(() => isMorphing(page)).toBe(true);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });

    await expect(page.getByTestId("lightbox")).toBeHidden();
    await expect(page).not.toHaveURL(/view=/);

    // Only the double-click is dropped.
    await openViewer(page);
  });

  test("the details panel has to be left before the viewer", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    // No way out of the viewer while the panel is open: its close control is
    // gone, and Escape closes the panel instead.
    const viewer = page.getByTestId("lightbox");
    await expect(viewer.getByTestId("lightbox-close")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toBeHidden();
    await expect(page).not.toHaveURL(/image=/);
    await expect(page).toHaveURL(/view=/);

    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(page).not.toHaveURL(/view=/);
  });
});

test.describe("Triage", () => {
  test("only offered when something is untriaged", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.getByTestId("sidebar").getByTestId("triage-link")).toBeHidden();

    await uploadImages(request, 2);
    await page.reload();
    await expect(page.getByTestId("sidebar").getByTestId("triage-link")).toBeVisible();
  });

  test("number keys file an image and the queue advances", async ({ page, request }) => {
    await uploadImages(request, 2);
    await createBoard(request, "Typography");
    // Through the sidebar, not `goto`: a client navigation is what reaches the
    // loader's redirect as a data request.
    await page.goto("/");
    await page.getByTestId("sidebar").getByTestId("triage-link").click();

    await expect(page.getByTestId("triage-position")).toHaveText("1 of 2");
    await expect(page.getByTestId("view-title")).toHaveText("Triage");
    // The heading is in the server HTML. The shortcut is not — it is attached
    // in an effect, and a "1" sent before that is ignored.
    await expect(page.locator("html")).toHaveAttribute("data-triage-keys", "true");

    // "1" toggles the first board without touching the mouse, and Enter saves
    // the draft and moves on.
    await page.keyboard.press("1");
    await expect(page.getByTestId("board-checkbox").first()).toBeChecked();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("triage-position")).toHaveText("2 of 2");

    // Filing an image revalidates the loader, which shrinks its untriaged
    // queue. That it has landed and the cursor still reads "2 of 2" is what
    // makes this a regression test for the queue being snapshotted.
    await expect(boardLink(page, "Typography")).toContainText("1");
    await expect(page.getByTestId("triage-position")).toHaveText("2 of 2");
    await expect(page.getByTestId("board-checkbox").first()).not.toBeChecked();

    await page.keyboard.press("s");
    await expect(page.getByTestId("triage-done")).toContainText("End of the queue");

    await page.goto("/");
    await expect(boardLink(page, "Typography")).toContainText("1");
  });

  test("the form is frozen while a save is pending", async ({ page, request }) => {
    await uploadImages(request, 2);
    await createBoard(request, "Alpha");
    await createBoard(request, "Beta");
    // Slow enough to press a key while the save is in flight.
    await page.route(/\/image\/[^/]+$/, async (route) => {
      if (route.request().method() === "POST") await new Promise((done) => setTimeout(done, 800));
      await route.continue();
    });
    await page.goto("/triage");
    await expect(page.locator("html")).toHaveAttribute("data-triage-keys", "true");

    const boxes = page.getByTestId("board-checkbox");
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await expect(boxes.first()).toBeDisabled();
    await page.keyboard.press("2");
    // Long enough for a tick from "2" to have rendered before it is ruled out:
    // there is no event to wait on when the right outcome is that nothing moves.
    // Read once rather than `not.toBeChecked()`, which would retry until the
    // next image's unticked box satisfied it.
    await page.waitForTimeout(150);
    expect(await boxes.nth(1).isChecked()).toBe(false);

    // Only what was sent is saved, and triage moves on once it has landed.
    await expect(page.getByTestId("triage-position")).toHaveText("2 of 2");
    await expect(boardLink(page, "Alpha")).toContainText("1");
    await expect(boardLink(page, "Beta")).not.toContainText("1");
  });
});

test.describe("Boards", () => {
  test("can be created from the sidebar", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("add-board-button").click();
    await page.getByTestId("add-board-input").fill("Moodboard");
    await page.getByTestId("add-board-input").press("Enter");

    await expect(boardLink(page, "Moodboard")).toBeVisible();
  });

  test("a board drop asks whether to add the imported images", async ({ page, request }) => {
    const boardId = await createBoard(request, "Moodboard");
    await page.goto(`/boards/${boardId}`);

    const first = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "stream-only.png", base64: first.toString("base64") }]);

    const dialog = page.getByTestId("import-dialog");
    await expect(dialog.getByTestId("import-dialog-title")).toHaveText("Import 1 file?");
    await expect(dialog).toContainText("Moodboard");
    await expect(tileImages(page)).toHaveCount(0);

    await dialog.getByTestId("import-only").click();
    await expect(dialog).toBeHidden();
    await expect(tileImages(page)).toHaveCount(0);

    const second = await png(700, 500, [20, 140, 80]);
    const third = await png(600, 600, [210, 110, 40]);
    await dropFiles(page, [
      { name: "on-board-1.png", base64: second.toString("base64") },
      { name: "on-board-2.png", base64: third.toString("base64") },
    ]);
    await expect(dialog.getByTestId("import-dialog-title")).toHaveText("Import 2 files?");
    const addToBoard = dialog.getByTestId("import-to-destination");
    await expect(addToBoard).toHaveText("Import and add to board");
    await addToBoard.click();

    await expect(tileImages(page)).toHaveCount(2);
    await page.goto("/");
    await expect(tileImages(page)).toHaveCount(3);
  });

  test("publishing shows a link to the address the app is served on", async ({
    page,
    context,
    request,
  }) => {
    const boardId = await createBoard(request, "Shareable");
    await page.goto(`/boards/${boardId}`);
    // By accessible name, because the button holds both labels and hides one.
    const publish = page.getByTestId("publish-button");
    const publicSwitch = page.getByTestId("publish-switch");
    await expect(publish).toHaveAccessibleName("Private");
    await publish.click();
    await publicSwitch.click();
    await expect(publish).toHaveAccessibleName("Public");

    // The regression this guards: the link used to be built from a hardcoded
    // port, so on any other one it pointed at whatever else was listening.
    const url = `${new URL(page.url()).origin}/board/shareable`;
    const link = page.getByTestId("public-url-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", url);

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const copy = page.getByTestId("copy-url-button");
    await copy.click();
    await expect(copy).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

    await publicSwitch.click();
    await expect(link).toBeHidden();
    await expect(publish).toHaveAccessibleName("Private");
  });

  test("renaming one from its settings menu", async ({ page, request }) => {
    const boardId = await createBoard(request, "Old name");
    await page.goto(`/boards/${boardId}`);

    await page.getByTestId("board-settings-button").click();
    await page.getByTestId("rename-board-item").click();
    const dialog = page.getByTestId("rename-board-dialog");
    await expect(dialog.getByTestId("rename-board-input")).toBeFocused();
    await page.keyboard.type("New name");
    await page.keyboard.press("Enter");

    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("view-title")).toHaveText("New name");
  });

  test("deleting one keeps its images", async ({ page, request }) => {
    await uploadImages(request, 1);
    const boardId = await createBoard(request, "Temporary");
    await page.goto("/");
    await openDetails(page);
    await page.getByTestId("lightbox").getByTestId("board-checkbox").first().click();
    await saveDetails(page);
    await closeDetailsAndViewer(page);

    await page.goto(`/boards/${boardId}`);
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByTestId("board-settings-button").click();
    await page.getByTestId("delete-board-item").click();

    await expect(page.getByTestId("view-title")).toHaveText("Stream");
    await expect(boardLink(page, "Temporary")).toBeHidden();
    await expect(tileImages(page)).toHaveCount(1);
  });
});

test.describe.skip("Tags", () => {
  test("a tag drop asks whether to tag the imported images", async ({ page, request }) => {
    // The tag has to exist before it can be a drop destination, and the panel is
    // the only way in — Tags are created by first use, not up front.
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);
    const panel = page.getByTestId("lightbox");
    await panel.getByTestId("asset-tag-input").fill("palette");
    await panel.getByTestId("asset-tag-input").press("Enter");
    await expect(panel.getByTestId("asset-tag")).toHaveText("palette ×");
    await closeDetailsAndViewer(page);

    await page.goto("/tag/palette");
    await expect(tileImages(page)).toHaveCount(1);

    const first = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "stream-only.png", base64: first.toString("base64") }]);

    const dialog = page.getByTestId("import-dialog");
    await expect(dialog.getByTestId("import-dialog-title")).toHaveText("Import 1 file?");
    await expect(dialog).toContainText("#palette");

    await dialog.getByTestId("import-only").click();
    await expect(dialog).toBeHidden();
    await expect(tileImages(page)).toHaveCount(1);

    const second = await png(700, 500, [20, 140, 80]);
    const third = await png(600, 600, [210, 110, 40]);
    await dropFiles(page, [
      { name: "tagged-1.png", base64: second.toString("base64") },
      { name: "tagged-2.png", base64: third.toString("base64") },
    ]);
    await expect(dialog.getByTestId("import-dialog-title")).toHaveText("Import 2 files?");
    const addTag = dialog.getByTestId("import-to-destination");
    await expect(addTag).toHaveText("Import and tag");
    await addTag.click();

    await expect(tileImages(page)).toHaveCount(3);
    await page.goto("/");
    await expect(tileImages(page)).toHaveCount(4);
    await expect(page.getByTestId("tag-link").filter({ hasText: "palette" })).toContainText("3");
  });
});
