import "~/app.css";
import { type ComponentProps, useRef, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { useFullscreen } from "./use-fullscreen";
import { VideoControls } from "./video-controls";

const ASSET = { width: 1280, height: 720, format: "mp4", byteSize: 2_500_000, durationMs: 60_000 };

type Media = {
  paused: boolean;
  ended: boolean;
  duration: number;
  currentTime: number;
  readyState: number;
  error: MediaError | null;
};

/**
 * A real `<video>` whose playback is a plain object, so a test can put it in
 * any state at once. The e2e suite is where a file actually plays.
 */
function stubVideo(element: HTMLVideoElement, initial: Partial<Media> = {}) {
  const media: Media = {
    paused: true,
    ended: false,
    duration: 60,
    currentTime: 0,
    readyState: 4,
    error: null,
    ...initial,
  };
  for (const key of Object.keys(media) as (keyof Media)[]) {
    Object.defineProperty(element, key, {
      configurable: true,
      get: () => media[key],
      set: (value) => {
        Object.assign(media, { [key]: value });
        element.dispatchEvent(new Event("timeupdate"));
      },
    });
  }
  element.play = vi.fn(async () => {
    media.paused = false;
    element.dispatchEvent(new Event("play"));
  });
  element.pause = vi.fn(() => {
    media.paused = true;
    element.dispatchEvent(new Event("pause"));
  });
  element.load = vi.fn(() => {
    media.error = null;
    element.dispatchEvent(new Event("loadstart"));
  });
  return {
    set(next: Partial<Media>) {
      Object.assign(media, next);
      element.dispatchEvent(new Event("timeupdate"));
    },
  };
}

function Harness({
  video,
  ...props
}: { video: HTMLVideoElement } & Partial<Omit<ComponentProps<typeof VideoControls>, "video">>) {
  const container = useRef<HTMLDivElement>(null);
  const [asset] = useState(ASSET);
  const fullscreen = useFullscreen(container, video);
  return (
    <div ref={container} style={{ width: 900 }}>
      <input data-testid="field" aria-label="Name" />
      <VideoControls video={video} asset={asset} fullscreen={fullscreen} shortcuts {...props} />
    </div>
  );
}

async function setup(
  initial?: Partial<Media>,
  props?: Partial<Omit<ComponentProps<typeof VideoControls>, "video">>,
) {
  await page.viewport(1000, 600);
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  const media = stubVideo(video, initial);
  await render(<Harness video={video} {...props} />);
  return { video, media };
}

// Base UI gives no way to mark the input inside a slider, so it is reached through its wrapper.
const seek = () => page.getByTestId("video-timeline").getByRole("slider");
const volume = () => page.getByTestId("video-volume").getByRole("slider");
const playButton = () => page.getByTestId("video-play");

afterEach(() => vi.restoreAllMocks());

describe("play and pause", () => {
  test("the button does both, and is named for what it will do", async () => {
    const { video } = await setup();
    await expect.element(playButton()).toHaveAccessibleName("Play");
    await userEvent.click(playButton());
    await expect.element(playButton()).toHaveAccessibleName("Pause");
    await userEvent.click(playButton());
    expect(video.paused).toBe(true);
  });

  test("starts by itself only when asked to", async () => {
    const { video } = await setup({}, { autoPlay: true });
    expect(video.play).toHaveBeenCalled();
    expect(video.loop).toBe(true);
  });

  test("offers a replay once the video has ended", async () => {
    await setup({ ended: true, currentTime: 60 });
    await expect.element(playButton()).toHaveAccessibleName("Replay");
  });

  test("a reader who asked for less motion gets neither autoplay nor a loop", async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      query.includes("prefers-reduced-motion")
        ? ({ matches: true } as MediaQueryList)
        : matchMedia(query),
    );
    const { video } = await setup({}, { autoPlay: true });
    expect(video.play).not.toHaveBeenCalled();
    expect(video.loop).toBe(false);
  });
});

describe("timeline", () => {
  test("shows elapsed and total time with the file's facts", async () => {
    await setup({ currentTime: 12.9 });
    await expect.element(page.getByTestId("video-time")).toHaveTextContent("0:12 / 1:00");
    await expect
      .element(page.getByTestId("video-timeline"))
      .toHaveTextContent("0:12 / 1:00· 1280×720· mp4· 2.4MB");
    await expect.element(seek()).toHaveAccessibleName("Seek");
    await expect.element(seek()).toHaveAttribute("aria-valuetext", "0:12 of 1:00");
  });

  test("uses the stored length until the file has said its own", async () => {
    await setup({ duration: Number.NaN });
    await expect.element(page.getByTestId("video-time")).toHaveTextContent("0:00 / 1:00");
  });

  test("clicking across it seeks", async () => {
    const { video } = await setup();
    const timeline = page.getByTestId("video-timeline");
    const { width, height } = timeline.element().getBoundingClientRect();
    await userEvent.click(timeline, { position: { x: width / 2, y: height / 2 } });
    expect(video.currentTime).toBeCloseTo(30, 0);
  });

  test("focused, the arrow keys seek and stop at either end", async () => {
    const { video, media } = await setup({ currentTime: 10 });
    (seek().element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(video.currentTime).toBeCloseTo(11);
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(video.currentTime).toBeCloseTo(6);
    media.set({ currentTime: 0.5 });
    await userEvent.keyboard("{ArrowLeft}");
    expect(video.currentTime).toBe(0);
  });
});

describe("sound", () => {
  test("mute goes both ways, back to the volume it had", async () => {
    const { video } = await setup();
    const mute = page.getByTestId("video-mute");
    await expect.element(mute).toHaveAccessibleName("Unmute");
    await userEvent.click(mute);
    expect(video.muted).toBe(false);
    await expect.element(mute).toHaveAccessibleName("Mute");

    await expect.element(volume()).toHaveAccessibleName("Volume");
    (volume().element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(volume()).toHaveAttribute("aria-valuetext", "95%");
    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(volume()).toHaveAttribute("aria-valuetext", "90%");
    expect(video.volume).toBeCloseTo(0.9);
    await userEvent.keyboard("{Home}");
    expect(video.muted).toBe(true);
    await userEvent.click(mute);
    expect(video.muted).toBe(false);
    expect(video.volume).toBeCloseTo(0.9);
  });
});

describe("buffering and errors", () => {
  test("a stall shows a spinner, but not straight away", async () => {
    const { media } = await setup({ paused: false });
    media.set({ readyState: 2 });
    await expect.element(playButton()).toHaveAttribute("aria-busy", "false");
    await expect.element(page.getByTestId("video-buffering")).toBeInTheDocument();
    media.set({ readyState: 4 });
    await expect.element(page.getByTestId("video-buffering")).not.toBeInTheDocument();
  });

  test("an error says so and can be retried", async () => {
    const { video } = await setup({ error: { code: 4 } as MediaError });
    await expect.element(page.getByTestId("video-error")).toHaveAttribute("role", "alert");
    await expect.element(page.getByTestId("video-controls")).not.toBeInTheDocument();
    await userEvent.click(page.getByTestId("video-retry"));
    expect(video.load).toHaveBeenCalled();
    await expect.element(page.getByTestId("video-controls")).toBeInTheDocument();
  });
});

describe("keys", () => {
  test("play, skip, step a frame and mute", async () => {
    const { video } = await setup({ currentTime: 20 });
    await userEvent.keyboard(" ");
    expect(video.paused).toBe(false);
    await userEvent.keyboard("l");
    expect(video.currentTime).toBe(25);
    await userEvent.keyboard("j");
    expect(video.currentTime).toBe(20);
    await userEvent.keyboard(".");
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBeCloseTo(20 + 1 / 30);
    await userEvent.keyboard("m");
    expect(video.muted).toBe(false);
    await userEvent.keyboard("k");
    expect(video.paused).toBe(false);
  });

  test("are left alone in a text field, and with a modifier held", async () => {
    const { video } = await setup();
    await userEvent.keyboard("{Meta>}k{/Meta}");
    await userEvent.click(page.getByTestId("field"));
    await userEvent.keyboard("km ");
    await expect.element(page.getByTestId("field")).toHaveValue("km ");
    expect(video.play).not.toHaveBeenCalled();
    expect(video.muted).toBe(true);
  });

  test("Space on a focused button presses that button only", async () => {
    const { video } = await setup();
    (page.getByTestId("video-mute").element() as HTMLElement).focus();
    await userEvent.keyboard(" ");
    expect(video.muted).toBe(false);
    expect(video.play).not.toHaveBeenCalled();
  });

  test("are off unless asked for", async () => {
    const { video } = await setup({}, { shortcuts: false });
    await userEvent.keyboard("k");
    expect(video.play).not.toHaveBeenCalled();
  });

  test("a control used with the pointer does not keep focus", async () => {
    await setup();
    await userEvent.click(page.getByTestId("video-mute"));
    await expect.poll(() => document.activeElement).toBe(document.body);
    await userEvent.click(page.getByTestId("video-timeline"));
    await expect.poll(() => document.activeElement).toBe(document.body);
  });
});

describe("on an iPhone", () => {
  test("fullscreen hands over to the system player, and there is no volume slider", async () => {
    vi.spyOn(document, "fullscreenEnabled", "get").mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, "volume", "get").mockReturnValue(1);
    const { video } = await setup();
    const enter = vi.fn();
    Object.assign(video, { webkitSupportsFullscreen: true, webkitEnterFullscreen: enter });
    video.dispatchEvent(new Event("loadedmetadata"));

    await userEvent.click(page.getByTestId("video-fullscreen"));
    expect(enter).toHaveBeenCalledOnce();
    await expect.element(page.getByTestId("video-mute")).toBeInTheDocument();
    await expect.element(page.getByTestId("video-volume")).not.toBeInTheDocument();
  });

  test("without any fullscreen, the button is not offered", async () => {
    vi.spyOn(document, "fullscreenEnabled", "get").mockReturnValue(false);
    await setup();
    await expect.element(page.getByTestId("video-fullscreen")).not.toBeInTheDocument();
  });
});
