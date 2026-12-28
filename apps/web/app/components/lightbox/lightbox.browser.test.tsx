import "~/app.css";
import { createRoutesStub } from "react-router";
import { describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Lightbox, type LightboxImage } from "./lightbox";

const image = (id: string, width = 1200, height = 800): LightboxImage => ({
  id,
  kind: "image",
  width,
  height,
  durationMs: null,
  format: "png",
  byteSize: 1000,
  title: id,
  sourcePageUrl: null,
});

const IMAGES = ["a", "b", "c", "d"].map((id) => image(id));

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const settle = () => Promise.all(document.getAnimations().map((a) => a.finished));

/** Every image in the strip, the open one and its neighbours, in order. */
const assets = () => page.getByTestId(/^lightbox-(image|neighbour)$/).elements() as HTMLElement[];
const openImage = () => page.getByTestId("lightbox-image");
const neighbourOf = (id: string) =>
  page
    .getByTestId("lightbox-neighbour")
    .elements()
    .find((el) => el.getAttribute("src") === `/img/${id}/medium`) as HTMLElement;

type Sample = { time: number; slot: number; target: number; painted: number };

const sideDim = () =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--lightbox-side-dim"));

/**
 * Every frame of a step, for every slot: the opacity the spring asked for (its
 * `--aside`, dimmed by `--lightbox-side-dim`) against the opacity actually
 * painted. The two should move together;
 * anything between them is a CSS transition lagging the spring.
 */
async function sampleStep(trigger: () => unknown) {
  const samples: Sample[] = [];
  const start = await nextFrame();

  await trigger();

  let still = 0;
  let last = "";
  while (still < 10) {
    const now = await nextFrame();
    const frame = assets().map((el) => ({
      time: now - start,
      slot: IMAGES.findIndex((image) => el.getAttribute("src") === `/img/${image.id}/medium`),
      target: 1 - sideDim() * parseFloat(getComputedStyle(el).getPropertyValue("--aside")),
      painted: parseFloat(getComputedStyle(el).opacity),
    }));
    samples.push(...frame);
    const signature = JSON.stringify(frame.map((s) => [s.target, s.painted]));
    still = signature === last ? still + 1 : 0;
    last = signature;
  }
  return samples;
}

function Harness() {
  return <Lightbox images={IMAGES} context="Test" />;
}

function HarnessWithPanel() {
  return (
    <Lightbox
      images={IMAGES}
      context="Test"
      panel={<input data-testid="panel-field" aria-label="Title" />}
    />
  );
}

async function open(Component = Harness, id = "a") {
  const Stub = createRoutesStub([{ path: "/", Component }]);
  await render(<Stub initialEntries={[`/?view=${id}`]} />);
  await expect.element(openImage()).toBeInTheDocument();
  await settle();
}

function expectInStep(samples: Sample[]) {
  for (const slot of [0, 1, 2]) {
    const series = samples.filter((s) => s.slot === slot);
    const trace = series
      .map((s) => `${Math.round(s.time)}ms ${s.target.toFixed(3)} → ${s.painted.toFixed(3)}`)
      .join("\n");
    const worst = Math.max(...series.map((s) => Math.abs(s.painted - s.target)));
    expect(
      worst,
      `slot ${slot} lags the spring by up to ${worst.toFixed(3)}\n${trace}`,
    ).toBeLessThan(0.02);
  }
}

describe("Lightbox strip", () => {
  test("stepping with the keyboard: painted opacity follows the spring", async () => {
    await open();
    expectInStep(
      await sampleStep(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })),
      ),
    );
  });

  test("a cursor resting on the open image doesn't hold it bright as it moves aside", async () => {
    await open();
    await userEvent.hover(openImage());
    expectInStep(
      await sampleStep(() =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })),
      ),
    );
  });

  test("moving the pointer onto a neighbour lifts it a little and leans it in", async () => {
    await open();
    const neighbour = neighbourOf("b");
    await userEvent.hover(neighbour);
    await settle();

    expect(parseFloat(getComputedStyle(neighbour).opacity)).toBeCloseTo(0.8);
    // b is the right-hand neighbour, so leaning in is leftwards.
    const lean = new DOMMatrix(getComputedStyle(neighbour.parentElement!).transform).m41;
    expect(lean).toBeLessThan(0);
  });

  test("stepping by clicking a neighbour: painted opacity follows the spring", async () => {
    await open();
    const neighbour = neighbourOf("b");
    expectInStep(await sampleStep(() => userEvent.click(neighbour)));
  });
});

describe("Lightbox on a video", () => {
  const VIDEOS = ["a", "b"].map((id): LightboxImage => ({
    ...image(id),
    kind: "video",
    durationMs: 4000,
    format: "webm",
  }));
  const shown = () => page.getByTestId("lightbox-video").element().getAttribute("src");

  async function openVideo(panel?: React.ReactNode) {
    const Stub = createRoutesStub([
      { path: "/", Component: () => <Lightbox images={VIDEOS} context="Test" panel={panel} /> },
    ]);
    await render(<Stub initialEntries={["/?view=a"]} />);
    await expect.element(page.getByTestId("lightbox-video")).toBeInTheDocument();
    await settle();
  }

  test("the arrow keys step, until the timeline is tabbed to", async () => {
    await openVideo();
    // There is no file behind the address, which would swap the timeline for an error.
    const video = page.getByTestId("lightbox-video").element();
    Object.defineProperty(video, "error", { get: () => null });
    video.dispatchEvent(new Event("timeupdate"));

    const seek = page.getByTestId("video-timeline").getByRole("slider");
    await expect.element(seek).toBeInTheDocument();
    await userEvent.keyboard("{Tab}");
    (seek.element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(shown()).toBe("/img/a/original");

    (seek.element() as HTMLElement).blur();
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(shown).toBe("/img/b/original");
  });

  test("the details panel leaves the video's own controls, and no way to step", async () => {
    await openVideo(<input data-testid="panel-field" aria-label="Title" />);
    await expect.element(page.getByTestId("lightbox-next")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("lightbox-close")).not.toBeInTheDocument();
    await expect.element(page.getByTestId(/^video-(controls|error)$/)).toBeInTheDocument();
  });
});

describe("Lightbox with the details panel open", () => {
  const shown = () => assets().map((el) => el.getAttribute("src"));

  test("shows only the open image, with no way to step or to close", async () => {
    await open(HarnessWithPanel, "b");

    expect(shown()).toEqual(["/img/b/medium"]);
    // Neither the step buttons nor the viewer's own close: the panel has to be
    // left first.
    expect(page.getByTestId("lightbox").element().querySelectorAll("button")).toHaveLength(0);
  });

  test("leaves the arrow keys to the panel", async () => {
    await open(HarnessWithPanel, "b");
    const field = page.getByTestId("panel-field").element() as HTMLInputElement;
    field.value = "ab";
    field.focus();
    field.setSelectionRange(2, 2);

    await userEvent.keyboard("{ArrowLeft}");
    await nextFrame();

    expect(field.selectionStart).toBe(1);
    expect(shown()).toEqual(["/img/b/medium"]);
  });
});
