import type { VideoPlayer } from "./use-video-player";

const SKIP = 5;
/** Browsers don't say what a file's frame rate is, so a frame is taken to be a 30th of a second. */
const FRAME = 1 / 30;

export type VideoAction =
  | "toggle"
  | "mute"
  | "fullscreen"
  | "back"
  | "forward"
  | "previous-frame"
  | "next-frame";

const KEYS: Record<string, VideoAction> = {
  " ": "toggle",
  k: "toggle",
  m: "mute",
  f: "fullscreen",
  j: "back",
  l: "forward",
  ",": "previous-frame",
  ".": "next-frame",
};

/**
 * What a key press does to the video. None of these is a key the viewer (← →
 * Escape), the board shortcuts (1–9) or triage (S → Enter) uses.
 */
export function videoAction(event: KeyboardEvent): VideoAction | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input:not([type=range]), textarea, select, [contenteditable]")) return null;
  // Space presses whatever has focus, so it is only the video's when nothing would take it.
  if (event.key === " " && target?.closest("button, a, [role=button], [role=checkbox]"))
    return null;
  return KEYS[event.key.toLowerCase()] ?? null;
}

export function runVideoAction(
  action: VideoAction,
  player: VideoPlayer,
  toggleFullscreen: () => void,
) {
  switch (action) {
    case "toggle":
      return player.toggle();
    case "mute":
      return player.toggleMute();
    case "fullscreen":
      return toggleFullscreen();
    case "back":
      return player.skip(-SKIP);
    case "forward":
      return player.skip(SKIP);
    case "previous-frame":
    case "next-frame":
      if (!player.paused) player.toggle();
      return player.skip(action === "next-frame" ? FRAME : -FRAME);
  }
}

/** How far a key moves the focused timeline, in seconds, or null for a key that isn't its own. */
export function timelineStep(event: { key: string; shiftKey: boolean }): number | null {
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowDown":
      return event.shiftKey ? -SKIP : -1;
    case "ArrowRight":
    case "ArrowUp":
      return event.shiftKey ? SKIP : 1;
    case "PageDown":
      return -SKIP;
    case "PageUp":
      return SKIP;
    default:
      return null;
  }
}

/** Whether a key press belongs to a slider someone has tabbed to, rather than to the viewer. */
export function isForSlider(event: KeyboardEvent): boolean {
  return event.target instanceof Element && event.target.matches("input[type=range]:focus-visible");
}
