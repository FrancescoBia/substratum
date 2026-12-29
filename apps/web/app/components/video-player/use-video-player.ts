import { useEffect, useRef, useState } from "react";

const EVENTS = [
  "play",
  "pause",
  "playing",
  "waiting",
  "canplay",
  "seeking",
  "seeked",
  "timeupdate",
  "durationchange",
  "volumechange",
  "loadstart",
  "ended",
  "error",
] as const;

/** How long a stall has to last before it is worth a spinner, in ms. */
const BUFFERING_DELAY = 250;

type Snapshot = {
  paused: boolean;
  ended: boolean;
  failed: boolean;
  stalled: boolean;
  muted: boolean;
  volume: number;
  canSetVolume: boolean;
  /** Both in seconds. `duration` is 0 until the file has said. */
  time: number;
  duration: number;
};

const EMPTY: Snapshot = {
  paused: true,
  ended: false,
  failed: false,
  stalled: false,
  muted: true,
  volume: 1,
  canSetVolume: false,
  time: 0,
  duration: 0,
};

function snapshotOf(video: HTMLVideoElement): Omit<Snapshot, "canSetVolume"> {
  return {
    paused: video.paused,
    ended: video.ended,
    failed: video.error !== null,
    stalled: !video.paused && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
    muted: video.muted || video.volume === 0,
    volume: video.volume,
    time: video.currentTime,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
  };
}

export type VideoPlayer = ReturnType<typeof useVideoPlayer>;

/**
 * What a `<video>` is doing, and the ways to change it. The element stays the
 * source of truth, so whatever else drives it, such as the iOS player or a
 * headset's pause button, shows up here too.
 *
 * Call it from the controls rather than from whatever lays out the video: it
 * renders every frame while the video plays.
 */
export function useVideoPlayer(
  video: HTMLVideoElement | null,
  { durationMs, autoPlay }: { durationMs: number | null; autoPlay: boolean },
) {
  const [snapshot, setSnapshot] = useState(EMPTY);
  const buffering = useBuffering(snapshot.stalled);
  const audibleVolume = useRef(1);

  useEffect(() => {
    if (!video) return;
    const canSetVolume = volumeCanBeSet();
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      setSnapshot({ ...snapshotOf(video), canSetVolume });
      if (!video.paused) frame = requestAnimationFrame(read);
    };
    for (const event of EVENTS) video.addEventListener(event, read);
    read();
    return () => {
      cancelAnimationFrame(frame);
      for (const event of EVENTS) video.removeEventListener(event, read);
      setSnapshot(EMPTY);
    };
  }, [video]);

  // Started here rather than by the `autoplay` attribute, so that a reader who
  // asked for less motion gets a still poster, and a clip that stops at its end.
  useEffect(() => {
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) set(video, { loop: false });
    else if (autoPlay) play(video);
  }, [video, autoPlay]);

  const duration = snapshot.duration || (durationMs ?? 0) / 1000;

  function seek(time: number) {
    if (video) set(video, { currentTime: Math.min(Math.max(time, 0), duration) });
  }

  return {
    ...snapshot,
    duration,
    buffering,
    seek,
    skip(seconds: number) {
      if (video) seek(video.currentTime + seconds);
    },
    toggle() {
      if (!video) return;
      if (video.paused) play(video);
      else video.pause();
    },
    toggleMute() {
      if (!video) return;
      const silent = video.muted || video.volume === 0;
      set(video, { muted: !silent, volume: video.volume || audibleVolume.current });
    },
    setVolume(volume: number) {
      if (!video) return;
      if (volume > 0) audibleVolume.current = volume;
      set(video, { volume, muted: volume === 0 });
    },
    retry() {
      if (!video) return;
      video.load();
      play(video);
    },
  };
}

/** True once a stall has lasted long enough to be worth a spinner. */
export function useBuffering(stalled: boolean): boolean {
  const [buffering, setBuffering] = useState(false);

  useEffect(() => {
    if (!stalled) return;
    const timer = setTimeout(() => setBuffering(true), BUFFERING_DELAY);
    return () => {
      clearTimeout(timer);
      setBuffering(false);
    };
  }, [stalled]);

  return buffering;
}

/** Refused when the browser won't autoplay, which leaves the video paused and the play button showing. */
export function play(video: HTMLVideoElement) {
  video.play().catch(() => {});
}

/** Changes to the element itself, which is not React's to own once it is on the page. */
function set(
  video: HTMLVideoElement,
  properties: Partial<Pick<HTMLVideoElement, "currentTime" | "loop" | "muted" | "volume">>,
) {
  Object.assign(video, properties);
}

/** iOS leaves volume to the hardware buttons: setting it there does nothing, and it always reads 1. */
function volumeCanBeSet(): boolean {
  const probe = document.createElement("video");
  probe.volume = 0.5;
  return probe.volume === 0.5;
}
