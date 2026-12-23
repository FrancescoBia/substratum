import { expect, test } from "@playwright/test";
import {
  captureImage,
  createBoard,
  detailsPanel,
  dropFiles,
  hydrated,
  openDetails,
  openViewer,
  png,
  resetLibrary,
  saveDetails,
  closeDetailsAndViewer,
  uploadImages,
  visibleImageIds,
} from "./helpers";

// One instance and one database are shared, so each test clears the library
// first — otherwise counts depend on which tests ran before.
test.beforeEach(async ({ request }) => {
  await resetLibrary(request);
});

test.describe("Stream and upload", () => {
  test("an empty instance explains both ways in", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Your Stream is empty" })).toBeVisible();
    await expect(page.getByText(/Drag images or videos anywhere/)).toBeVisible();
    await expect(page.getByRole("link", { name: /Stream/ })).toBeVisible();
  });

  test("uploaded images appear in the grid", async ({ page, request }) => {
    await uploadImages(request, 3);
    await page.goto("/");

    await expect(page.getByText("3 Images")).toBeVisible();
    await expect(page.locator("main img")).toHaveCount(3);

    // Thumbnails must be served, not broken — a 404 would still render an <img>.
    const loaded = await page
      .locator("main img")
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

    const layoutButton = page.getByRole("button", { name: /^Grid type/ });
    await expect(layoutButton).toHaveAccessibleName("Grid type: Grid");
    await expect(page.locator('[data-layout="flat"]')).toBeVisible();

    // File an image so the same preference can be checked in a Board view.
    await openDetails(page);
    await page.getByRole("dialog").getByRole("checkbox").first().click();
    await saveDetails(page);
    await closeDetailsAndViewer(page);

    await layoutButton.click();
    await expect(layoutButton).toHaveAccessibleName("Grid type: Mosaic");
    await expect(page.locator('[data-layout="mosaic"]')).toBeVisible();

    // Remembered on the server, so the very first paint is already the mosaic
    // rather than the flat grid swapping over after hydration.
    await expect
      .poll(async () => (await request.get("/")).text())
      .toContain('data-layout="mosaic"');

    // The regression this guards: the mosaic used to be CSS multi-column, which
    // fills a whole column before starting the next, so tile 2 rendered *below*
    // tile 1. No class assertion can see that — only geometry can.
    const tiles = page.locator('[data-layout="mosaic"] > div');
    const firstTile = await tiles.nth(0).boundingBox();
    const secondTile = await tiles.nth(1).boundingBox();
    if (!firstTile || !secondTile) throw new Error("mosaic tiles have no layout box");
    expect(secondTile.x).toBeGreaterThan(firstTile.x + firstTile.width / 2);
    expect(Math.abs(secondTile.y - firstTile.y)).toBeLessThan(2);

    // And the mosaic's actual promise: a tile is as tall as its own proportions
    // rather than cropped to the flat grid's uniform square.
    const thumbnail = page.locator('[data-layout="mosaic"] img').first();
    const declared = await thumbnail.evaluate((node) => {
      const image = node as HTMLImageElement;
      return Number(image.getAttribute("height")) / Number(image.getAttribute("width"));
    });
    const thumbnailBox = await thumbnail.boundingBox();
    if (!thumbnailBox) throw new Error("mosaic thumbnail has no layout box");
    expect(thumbnailBox.height / thumbnailBox.width).toBeCloseTo(declared, 1);

    await page.goto(`/boards/${boardId}`);
    await expect(page.locator('[data-layout="mosaic"]')).toBeVisible();
    await hydrated(page);

    // A Board sets the same preference from the same header button.
    await layoutButton.click();
    await expect(layoutButton).toHaveAccessibleName("Grid type: Grid");
    await expect(page.locator('[data-layout="flat"]')).toBeVisible();
  });

  test("dropping files on the page uploads them", async ({ page }) => {
    await page.goto("/");
    const before = (await visibleImageIds(page)).length;

    const buffer = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "dropped.png", base64: buffer.toString("base64") }]);

    await expect(page.locator("main img")).toHaveCount(before + 1);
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

    await expect(page.locator("main img")).toHaveCount(1);

    await card.getByRole("button", { name: "Dismiss" }).click();
    await expect(card).toBeHidden();
  });
});

test.describe("Detail panel", () => {
  test("opens beside the image, with no source for an upload", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByRole("dialog");
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Source page")).toHaveValue("");
    // Both params, because the panel is a column inside the viewer rather than
    // a surface that replaces it.
    await expect(page).toHaveURL(/\?.*view=/);
    await expect(page).toHaveURL(/\?.*image=/);
    // No preview of its own at this width — the viewer is already showing it.
    await expect(panel.locator("a[href$='/original'] img")).toBeHidden();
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
    const viewer = page.getByRole("dialog");
    const details = viewer.getByRole("link", { name: "Edit", exact: true });
    await expect(viewer.getByText("1 / 2")).toBeVisible();
    const facts = viewer.locator("p", { hasText: "PNG" });
    await expect(facts).toBeVisible();

    await details.click();
    await expect(page).toHaveURL(/image=/);
    await expect(detailsPanel(page)).toBeVisible();

    // The panel describes the Image now, so the viewer's captions, the Edit
    // control and the viewer's own close all go.
    await expect(details).toBeHidden();
    await expect(viewer.getByText("1 / 2")).toBeHidden();
    await expect(facts).toBeHidden();
    await expect(viewer.getByRole("button", { name: "Close", exact: true })).toBeHidden();

    // Closing the panel brings them back, leaving the viewer up.
    await detailsPanel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page).not.toHaveURL(/image=/);
    await expect(page).toHaveURL(/view=/);
    await expect(details).toBeVisible();
    await expect(viewer.getByText("1 / 2")).toBeVisible();
  });

  test("holds the viewer on the image it is editing", async ({ page, request }) => {
    await uploadImages(request, 2);
    await page.goto("/");
    const ids = await visibleImageIds(page);
    await openDetails(page);

    await page.keyboard.press("ArrowRight");

    await expect(page).toHaveURL(new RegExp(`view=${ids[0]}`));
    await expect(page).toHaveURL(new RegExp(`image=${ids[0]}`));
    await expect(page.getByRole("button", { name: "Next image" })).toBeHidden();
  });

  test("asks before closing with unsaved changes, and can discard them", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = detailsPanel(page);
    const name = panel.getByPlaceholder("Untitled");
    await name.fill("Not kept");

    // Closing the panel is held back to ask, and keeping on editing keeps
    // the draft.
    await page.keyboard.press("Escape");
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(confirm).toBeHidden();
    await expect(name).toHaveValue("Not kept");

    // Cancel asks too, and discarding from the prompt closes the panel with
    // nothing written.
    await panel.getByRole("button", { name: "Cancel" }).click();
    await confirm.getByRole("button", { name: "Discard" }).click();
    await expect(page).not.toHaveURL(/image=/);
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(detailsPanel(page).getByPlaceholder("Untitled")).toHaveValue("");
  });

  test("Cancel closes the panel straight away when nothing has changed", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    await detailsPanel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(page).not.toHaveURL(/image=/);
    await expect(page).toHaveURL(/view=/);
  });

  test("naming an image shows the name everywhere it is rendered", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByRole("dialog");
    // An uploaded Image has no source page title to fall back to.
    await expect(panel.getByPlaceholder("Untitled")).toHaveValue("");
    await panel.getByPlaceholder("Untitled").fill("Brutalist stairwell");
    await saveDetails(page);

    // The viewer's title, which comes back once the panel is closed…
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toBeHidden();
    await expect(
      // A span: the dialog's accessible name is the same text, in a hidden h2.
      page.getByRole("dialog").locator("span", { hasText: /^Brutalist stairwell$/ }),
    ).toBeVisible();

    // …and the tile in the grid.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(
      page.getByRole("link", { name: "Brutalist stairwell", exact: true }),
    ).toBeVisible();

    // And it survives a reload, so it was written rather than only held in state.
    await page.reload();
    await openDetails(page);
    await expect(page.getByRole("dialog").getByPlaceholder("Untitled")).toHaveValue(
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

    const panel = page.getByRole("dialog");
    const name = panel.getByPlaceholder("Concrete Monthly");
    await name.fill("My own name");
    await saveDetails(page);
    await expect(panel.getByText("Falling back to the source page title.")).toBeHidden();

    await name.fill("");
    await saveDetails(page);
    // The captured title stands in again, and was never overwritten.
    await expect(panel.getByText("Falling back to the source page title.")).toBeVisible();
    await closeDetailsAndViewer(page);
    await expect(page.getByRole("link", { name: "Concrete Monthly", exact: true })).toBeVisible();
  });

  test("a source page url can be added to an upload and is validated", async ({
    page,
    request,
  }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByRole("dialog");
    const url = panel.getByPlaceholder("example.com/page");
    const error = panel.getByText("Enter a web address, like example.com/page.");

    // Rejected when it isn't an address, and the field says so rather than
    // silently dropping the edit.
    await url.fill("not a url");
    await url.blur();
    await expect(error).toBeVisible();
    // Saving is refused too: no link to open appeared.
    await panel.getByRole("button", { name: "Save changes" }).click();
    await expect(error).toBeVisible();
    await expect(panel.getByRole("link", { name: "Open source page" })).toBeHidden();

    // The scheme is optional: a bare address is stored as https.
    await url.fill("example.invalid/found-here");
    await saveDetails(page);
    await expect(panel.getByText("Uploaded — no source page")).toBeHidden();
    await expect(panel.getByRole("link", { name: "Open source page" })).toHaveAttribute(
      "href",
      "https://example.invalid/found-here",
    );
  });

  test.skip("tagging from the panel updates the sidebar", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    const panel = page.getByRole("dialog");
    await panel.getByPlaceholder("Add a tag…").fill("Editorial Layout");
    await panel.getByPlaceholder("Add a tag…").press("Enter");
    await saveDetails(page);

    // Normalized to lowercase and hyphenated on the way in.
    await expect(panel.getByText("editorial-layout ×")).toBeVisible();

    // The panel is a modal, so everything behind it is aria-hidden — the
    // sidebar is only reachable by role once it's closed.
    await closeDetailsAndViewer(page);
    await expect(page.getByRole("link", { name: /editorial-layout/ })).toBeVisible();
  });

  test("assigning a board updates its sidebar count and view", async ({ page, request }) => {
    await uploadImages(request, 2);
    await createBoard(request, "Dark UI");
    await page.goto("/");

    await openDetails(page);
    const panel = page.getByRole("dialog");
    const darkUi = panel.getByRole("checkbox").first();
    await darkUi.click();
    await saveDetails(page);
    await expect(darkUi).toBeChecked();
    await closeDetailsAndViewer(page);

    const boardLink = page.getByRole("link", { name: /Dark UI/ });
    await expect(boardLink).toContainText("1");

    await boardLink.click();
    await expect(page.getByRole("heading", { name: "Dark UI" })).toBeVisible();
    await expect(page.locator("main img")).toHaveCount(1);
  });

  test("number keys tick boards, and need Alt while typing", async ({ page, request }) => {
    await uploadImages(request, 1);
    await createBoard(request, "Dark UI");
    await page.goto("/");

    await openDetails(page);
    const panel = detailsPanel(page);
    const darkUi = panel.getByRole("checkbox").first();
    const hint = panel.locator("[data-slot=kbd-group]").first();

    await expect(hint).toHaveText("1");
    await page.keyboard.press("1");
    await expect(darkUi).toBeChecked();

    const note = panel.getByLabel("Note");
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
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Move to Trash/ })
      .click();
    await trashed;
    // It leaves at first either way, so give it time to come back.
    await page.waitForTimeout(1000);

    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.locator("main img")).toHaveCount(1);
  });

  test("trashing removes it from the Stream and it can be restored", async ({ page, request }) => {
    await uploadImages(request, 2);
    await page.goto("/");

    await openDetails(page);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Move to Trash/ })
      .click();

    await expect(page.locator("main img")).toHaveCount(1);

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("link", { name: /Open Trash/ }).click();
    await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
    await page.locator("main .group").first().hover();
    await page
      .getByRole("button", { name: /Restore/ })
      .first()
      .click();

    await page.getByRole("link", { name: /Stream/ }).click();
    await expect(page.locator("main img")).toHaveCount(2);
  });
});

test.describe("Full-size view", () => {
  test("a tile opens the image over the grid and arrows walk it", async ({ page, request }) => {
    await uploadImages(request, 3);
    await page.goto("/");
    const ids = await visibleImageIds(page);

    await page.locator("main a").first().click();
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[0]}`));

    const viewer = page.getByRole("dialog");
    await expect(viewer.locator("img[data-current]")).toHaveAttribute(
      "src",
      `/img/${ids[0]}/medium`,
    );
    await expect(viewer.getByText("1 / 3")).toBeVisible();
    // The grid is still there underneath, ready for the tile to morph back to.
    await expect(page.locator("main img")).toHaveCount(3);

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
    await expect(viewer.getByText("2 / 3")).toBeVisible();
    expect(loaderFetches).toEqual([]);

    // Stepping stops at either end rather than wrapping round.
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[0]}`));
    await expect(viewer.getByText("1 / 3")).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Previous image" })).toBeDisabled();
    await expect(viewer.getByRole("button", { name: "Next image" })).toBeEnabled();

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(new RegExp(`\\?view=${ids[2]}`));
    await expect(viewer.getByText("3 / 3")).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Next image" })).toBeDisabled();

    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(page).not.toHaveURL(/view=/);
  });

  test("the details panel has to be left before the viewer", async ({ page, request }) => {
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);

    // No way out of the viewer while the panel is open: its close control is
    // gone, and Escape closes the panel instead.
    const viewer = page.getByRole("dialog");
    await expect(viewer.getByRole("button", { name: "Close", exact: true })).toBeHidden();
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
    await expect(page.getByRole("link", { name: /Triage/ })).toBeHidden();

    await uploadImages(request, 2);
    await page.reload();
    await expect(page.getByRole("link", { name: /Triage/ })).toBeVisible();
  });

  test("number keys file an image and the queue advances", async ({ page, request }) => {
    await uploadImages(request, 2);
    await createBoard(request, "Typography");
    // Through the sidebar, not `goto`: a client navigation is what reaches the
    // loader's redirect as a data request.
    await page.goto("/");
    await page.getByRole("link", { name: /Triage/ }).click();

    await expect(page.getByText("1 of 2")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Triage" })).toBeVisible();
    // The heading is in the server HTML. The shortcut is not — it is attached
    // in an effect, and a "1" sent before that is ignored.
    await expect(page.locator("html")).toHaveAttribute("data-triage-keys", "true");

    // "1" toggles the first board without touching the mouse, and Enter saves
    // the draft and moves on.
    await page.keyboard.press("1");
    await expect(page.getByRole("checkbox").first()).toBeChecked();
    await page.keyboard.press("Enter");
    await expect(page.getByText("2 of 2")).toBeVisible();

    // Filing an image revalidates the loader, which shrinks its untriaged
    // queue. That it has landed and the cursor still reads "2 of 2" is what
    // makes this a regression test for the queue being snapshotted.
    await expect(page.getByRole("link", { name: /Typography/ })).toContainText("1");
    await expect(page.getByText("2 of 2")).toBeVisible();
    await expect(page.getByRole("checkbox").first()).not.toBeChecked();

    await page.keyboard.press("s");
    await expect(page.getByRole("heading", { name: "End of the queue" })).toBeVisible();

    await page.goto("/");
    await expect(page.getByRole("link", { name: /Typography/ })).toContainText("1");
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

    const boxes = page.getByRole("checkbox");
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
    await expect(page.getByText("2 of 2")).toBeVisible();
    await expect(page.getByRole("link", { name: /Alpha/ })).toContainText("1");
    await expect(page.getByRole("link", { name: /Beta/ })).not.toContainText("1");
  });
});

test.describe("Boards", () => {
  test("can be created from the sidebar", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Add board" }).click();
    await page.getByPlaceholder("Board name…").fill("Moodboard");
    await page.getByPlaceholder("Board name…").press("Enter");

    await expect(page.getByRole("link", { name: /Moodboard/ })).toBeVisible();
  });

  test("a board drop asks whether to add the imported images", async ({ page, request }) => {
    const boardId = await createBoard(request, "Moodboard");
    await page.goto(`/boards/${boardId}`);

    const first = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "stream-only.png", base64: first.toString("base64") }]);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Import 1 file?" })).toBeVisible();
    await expect(dialog).toContainText("Moodboard");
    await expect(page.locator("main img")).toHaveCount(0);

    await dialog.getByRole("button", { name: "Import only" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("main img")).toHaveCount(0);

    const second = await png(700, 500, [20, 140, 80]);
    const third = await png(600, 600, [210, 110, 40]);
    await dropFiles(page, [
      { name: "on-board-1.png", base64: second.toString("base64") },
      { name: "on-board-2.png", base64: third.toString("base64") },
    ]);
    await expect(page.getByRole("heading", { name: "Import 2 files?" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Import and add to board" }).click();

    await expect(page.locator("main img")).toHaveCount(2);
    await page.goto("/");
    await expect(page.locator("main img")).toHaveCount(3);
  });

  test("publishing shows a link to the address the app is served on", async ({
    page,
    context,
    request,
  }) => {
    const boardId = await createBoard(request, "Shareable");
    await page.goto(`/boards/${boardId}`);
    await page.getByRole("button", { name: "Private" }).click();
    await page.getByRole("switch", { name: "Public URL" }).click();
    await expect(page.getByRole("button", { name: "Public" })).toBeVisible();

    // The regression this guards: the link used to be built from a hardcoded
    // port, so on any other one it pointed at whatever else was listening.
    const url = `${new URL(page.url()).origin}/board/shareable`;
    const link = page.locator(`a[href="${url}"]`);
    await expect(link).toBeVisible();

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

    await page.getByRole("switch", { name: "Public URL" }).click();
    await expect(link).toBeHidden();
    await expect(page.getByRole("button", { name: "Private" })).toBeVisible();
  });

  test("renaming one from its settings menu", async ({ page, request }) => {
    const boardId = await createBoard(request, "Old name");
    await page.goto(`/boards/${boardId}`);

    await page.getByRole("button", { name: "Board settings" }).click();
    await page.getByRole("menuitem", { name: "Rename board" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename board" });
    await expect(dialog.getByLabel("Board name")).toBeFocused();
    await page.keyboard.type("New name");
    await page.keyboard.press("Enter");

    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "New name" })).toBeVisible();
  });

  test("deleting one keeps its images", async ({ page, request }) => {
    await uploadImages(request, 1);
    const boardId = await createBoard(request, "Temporary");
    await page.goto("/");
    await openDetails(page);
    await page.getByRole("dialog").getByRole("checkbox").first().click();
    await saveDetails(page);
    await closeDetailsAndViewer(page);

    await page.goto(`/boards/${boardId}`);
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Board settings" }).click();
    await page.getByRole("menuitem", { name: "Delete board" }).click();

    await expect(page.getByRole("heading", { name: "Stream" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Temporary/ })).toBeHidden();
    await expect(page.locator("main img")).toHaveCount(1);
  });
});

test.describe.skip("Tags", () => {
  test("a tag drop asks whether to tag the imported images", async ({ page, request }) => {
    // The tag has to exist before it can be a drop destination, and the panel is
    // the only way in — Tags are created by first use, not up front.
    await uploadImages(request, 1);
    await page.goto("/");
    await openDetails(page);
    const panel = page.getByRole("dialog");
    await panel.getByPlaceholder("Add a tag…").fill("palette");
    await panel.getByPlaceholder("Add a tag…").press("Enter");
    await expect(panel.getByText("palette ×")).toBeVisible();
    await closeDetailsAndViewer(page);

    await page.goto("/tag/palette");
    await expect(page.locator("main img")).toHaveCount(1);

    const first = await png(500, 700, [120, 90, 200]);
    await dropFiles(page, [{ name: "stream-only.png", base64: first.toString("base64") }]);

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Import 1 file?" })).toBeVisible();
    await expect(dialog).toContainText("#palette");

    await dialog.getByRole("button", { name: "Import only" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator("main img")).toHaveCount(1);

    const second = await png(700, 500, [20, 140, 80]);
    const third = await png(600, 600, [210, 110, 40]);
    await dropFiles(page, [
      { name: "tagged-1.png", base64: second.toString("base64") },
      { name: "tagged-2.png", base64: third.toString("base64") },
    ]);
    await expect(page.getByRole("heading", { name: "Import 2 files?" })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Import and tag" }).click();

    await expect(page.locator("main img")).toHaveCount(3);
    await page.goto("/");
    await expect(page.locator("main img")).toHaveCount(4);
    await expect(page.getByRole("link", { name: /palette/ })).toContainText("3");
  });
});
