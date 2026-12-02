import { type MouseEvent, type PointerEvent, type RefObject, useRef } from "react";
import type { StripHold } from "./use-strip-spring";

/** How far a finger moves before the gesture commits to an axis, in px. */
const SLOP = 10;

/** Past either end the strip gives this much per pixel dragged: resistance, not a wall. */
const RUBBER_BAND = 0.3;

/** A swipe steps once it is this far to the next image, in slots... */
const STEP_DISTANCE = 0.35;
/** ...or once it is let go at least this fast, in px/ms, whatever the distance. */
const FLICK_SPEED = 0.3;

/** A pull closes past this far down, in px... */
const CLOSE_DISTANCE = 120;
/** ...or when let go this fast, in px/ms, having come at least `SLOP` down. */
const CLOSE_SPEED = 0.5;

/** How much of the pointer's recent path the release speed is measured over, in ms. */
const VELOCITY_WINDOW = 100;

type Sample = { t: number; x: number; y: number };

type Gesture = {
  pointerId: number;
  x: number;
  y: number;
  /** Which way it committed: along the strip, down to close, or to nothing. */
  axis: "x" | "y" | "none" | null;
  /** Pixels per slot, measured once the swipe commits. */
  pitch: number;
  /** Where the strip was when the swipe committed, which mid-glide is not `index`. */
  from: number;
  samples: Sample[];
};

/**
 * The viewer's touch gestures, the ones a phone's own photo viewer has taught:
 *
 * - **Swipe sideways** to step. The strip follows the finger the whole way and
 *   is let go into its spring at the finger's speed, so a flick and a slow drag
 *   both land as one motion. Past the first or last image it gives a little and
 *   springs back.
 * - **Pull down** to close. The image follows the finger and shrinks as it
 *   goes while the page shows through behind; let go far or fast enough and it
 *   closes from wherever it was, flying back into its tile, otherwise it
 *   settles back.
 *
 * Touch and pen only: with a mouse a drag is not how anyone expects to move
 * between pictures, and a click already steps or closes. The stage is
 * `touch-action: pinch-zoom`, so one finger is entirely this hook's while two
 * still zoom the page — and a second finger landing cancels the gesture.
 */
export function useStripGestures({
  stage,
  index,
  total,
  hold,
  canSwipe,
  onStep,
  onClose,
  onPull,
}: {
  stage: RefObject<HTMLDivElement | null>;
  index: number;
  total: number;
  hold: StripHold;
  canSwipe: boolean;
  onStep: (delta: number) => void;
  /** Pulling down is only offered when there is somewhere to close to. */
  onClose?: () => void;
  /** How far through a pull to close it is, 0 to 1, for the scrim and the chrome. */
  onPull?: (progress: number, settling: boolean) => void;
}) {
  const gesture = useRef<Gesture | null>(null);
  // The click that follows a drag must not also step to a neighbour or close.
  const dragged = useRef(false);

  function resetPull(settling: boolean) {
    const element = stage.current;
    if (!element) return;
    styleStage(element, {
      transition: settling
        ? "translate var(--lightbox-duration) var(--lightbox-ease), scale var(--lightbox-duration) var(--lightbox-ease)"
        : "",
      translate: "",
      scale: "",
    });
    if (settling) {
      element.addEventListener("transitionend", () => styleStage(element, { overflow: "" }), {
        once: true,
      });
    } else {
      styleStage(element, { overflow: "" });
    }
    onPull?.(0, settling);
  }

  function cancel() {
    const current = gesture.current;
    gesture.current = null;
    if (current?.axis === "x") hold.release(0);
    if (current?.axis === "y") resetPull(true);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    dragged.current = false;
    if (event.pointerType === "mouse") return;
    if (gesture.current) {
      cancel();
      return;
    }
    // Leave the bottom of a playing video alone: that is its scrubber.
    const target = event.target as HTMLElement;
    if (target instanceof HTMLVideoElement) {
      const bounds = target.getBoundingClientRect();
      if (event.clientY > bounds.bottom - 56) return;
    }

    gesture.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      axis: null,
      pitch: 1,
      from: index,
      samples: [{ t: event.timeStamp, x: event.clientX, y: event.clientY }],
    };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    const element = stage.current;
    if (!current || !element || event.pointerId !== current.pointerId) return;

    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;

    if (current.axis === null) {
      if (Math.hypot(dx, dy) < SLOP) return;
      if (Math.abs(dx) > Math.abs(dy)) current.axis = canSwipe && total > 1 ? "x" : "none";
      else current.axis = dy > 0 && onClose ? "y" : "none";
      if (current.axis === "none") return;

      dragged.current = true;
      // Throws if the pointer has already gone, in which case there is
      // nothing left to follow anyway.
      try {
        element.setPointerCapture(event.pointerId);
      } catch {}
      if (current.axis === "x") {
        current.pitch = slotPitch(element);
        current.from = hold.position();
      } else {
        // The stage clips the strip to itself, which a pulled image is free to leave.
        styleStage(element, { transition: "", overflow: "visible" });
      }
    }
    if (current.axis === "none") return;

    current.samples.push({ t: event.timeStamp, x: event.clientX, y: event.clientY });
    while (current.samples.length > 2 && event.timeStamp - current.samples[0].t > VELOCITY_WINDOW) {
      current.samples.shift();
    }

    if (current.axis === "x") {
      let at = current.from - dx / current.pitch;
      if (at < 0) at *= RUBBER_BAND;
      if (at > total - 1) at = total - 1 + (at - (total - 1)) * RUBBER_BAND;
      hold.move(at);
      return;
    }

    // Down only: pushing the image up past where it started does nothing.
    const down = Math.max(dy, 0);
    const progress = Math.min(down / (element.clientHeight / 2), 1);
    styleStage(element, { translate: `${dx}px ${down}px`, scale: `${1 - 0.3 * progress}` });
    onPull?.(progress, false);
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    gesture.current = null;
    if (current.axis === null || current.axis === "none") return;

    const first = current.samples[0];
    const elapsed = Math.max(event.timeStamp - first.t, 1);
    const vx = (event.clientX - first.x) / elapsed;
    const vy = (event.clientY - first.y) / elapsed;

    if (current.axis === "x") {
      const delta = swipeStep({
        slots: -(event.clientX - current.x) / current.pitch,
        velocity: vx,
        index,
        total,
      });

      // Stepped first, so the spring is let go towards where it is now headed.
      if (delta !== 0) onStep(delta);
      hold.release((-vx * 1000) / current.pitch);
      return;
    }

    const down = event.clientY - current.y;
    if (down > CLOSE_DISTANCE || (vy > CLOSE_SPEED && down > SLOP)) {
      // Left where the finger let go of it: the close flies from there.
      onClose?.();
    } else {
      resetPull(true);
    }
  }

  function onPointerCancel(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointerId === event.pointerId) cancel();
  }

  function onClickCapture(event: MouseEvent) {
    if (!dragged.current) return;
    dragged.current = false;
    event.stopPropagation();
    event.preventDefault();
  }

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture };
}

/**
 * Which way a swipe let go steps: -1, 0 or 1. It goes by how far the finger
 * moved, in slots (forward is positive), not by where the strip is. Caught
 * mid-glide, the strip is still short of the open image, so measuring from
 * there would count a whole swipe as only part of one.
 */
export function swipeStep({
  slots,
  velocity,
  index,
  total,
}: {
  slots: number;
  velocity: number;
  index: number;
  total: number;
}): -1 | 0 | 1 {
  let delta: -1 | 0 | 1 = 0;
  if (Math.abs(velocity) > FLICK_SPEED) delta = velocity < 0 ? 1 : -1;
  else if (Math.abs(slots) > STEP_DISTANCE) delta = slots > 0 ? 1 : -1;
  if (index + delta < 0 || index + delta > total - 1) return 0;
  return delta;
}

/**
 * Moves the stage outside React, since it follows the finger every frame. The
 * stage is the strip's element, so this is the strip's business, not a prop
 * being changed under its owner.
 */
function styleStage(
  element: HTMLElement,
  style: Partial<Pick<CSSStyleDeclaration, "translate" | "scale" | "transition" | "overflow">>,
) {
  Object.assign(element.style, style);
}

/**
 * How far the finger has to travel to move the strip one whole slot: the open
 * image going from the middle to where a neighbour hangs off the edge, which
 * is half the stage plus half the image, less the sliver of it that still shows.
 */
function slotPitch(stage: HTMLElement): number {
  const open = stage.querySelector<HTMLElement>("[data-current]")?.parentElement;
  const peek = parseFloat(getComputedStyle(stage).getPropertyValue("--peek")) || 0;
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const width = open?.offsetWidth ?? stage.clientWidth;
  return Math.max((stage.clientWidth + width) / 2 - peek * rem, 1);
}
