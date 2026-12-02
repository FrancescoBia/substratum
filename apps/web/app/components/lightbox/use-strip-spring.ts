import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * The strip is moved by a spring rather than a CSS transition, for the two
 * things a fixed curve gets wrong when stepping:
 *
 * - It answers at once. A spring pulls hardest when it is furthest from where
 *   it is going, so the strip is already moving on the frame after the key,
 *   and the resistance is all at the far end, where it settles into place.
 * - It keeps its speed when the target moves. A transition restarted from
 *   wherever it had got to starts again from rest, so quick steps stutter —
 *   lurch, brake, lurch. A spring just has somewhere new to go, so a run of
 *   steps reads as one glide that slows down once the steps stop.
 *
 * Critically damped, so it never overshoots: ω = √180 ≈ 13.4/s puts a step
 * half way there in ~125ms and within 1% of it in ~500ms.
 */
const SPRING_STIFFNESS = 180;
const SPRING_DAMPING = 2 * Math.sqrt(SPRING_STIFFNESS);

/**
 * How far the strip may trail its target, in slots. A spring following steady
 * steps trails them by 2/ω slots per step-per-second — about 1.6 slots for
 * someone tapping eleven times a second — so this leaves room for quick
 * tapping to glide. Arrows held down repeat faster than any spring worth
 * looking at can follow; past this the strip is dragged along rather than
 * left to fall further and further behind.
 */
const MAX_LAG = 2.5;

/**
 * Drives the strip's position towards `target` and calls `paint` with it on
 * every frame. Painting happens outside React — a render per frame for
 * something only styles depend on would be all cost — but also once after
 * every render, so slots that have just mounted are placed before the browser
 * gets to draw them where they are not.
 *
 * `paint` also gets the strip's velocity, in slots per second.
 *
 * Returns the position the strip last came to rest at, or `null` before it
 * first has: the one moment it is worth starting expensive work. Never sooner
 * than a frame after a render, which is what the opening morph needs.
 *
 * Also returns `hold`, for a finger dragging the strip: while held it is
 * wherever the finger puts it, and let go it carries on from there at the
 * finger's speed, so a swipe hands over to the spring without a seam.
 */
export function useStripSpring(
  target: number,
  paint: (at: number, velocity: number) => void,
): { settledAt: number | null; hold: StripHold } {
  const spring = useRef<SpringState>({
    at: target,
    velocity: 0,
    target,
    frame: 0,
    last: 0,
    restFrame: 0,
    held: false,
  });
  const paintRef = useRef(paint);
  const [settledAt, setSettledAt] = useState<number | null>(null);
  const settle = useCallback((at: number) => setSettledAt(at), []);

  // Stable, and only ever reads the spring through its ref when called, which
  // is from a pointer handler rather than during a render.
  const hold = useMemo<StripHold>(
    () => ({
      position: () => spring.current.at,
      move(at) {
        const state = spring.current;
        cancelAnimationFrame(state.frame);
        state.frame = 0;
        state.held = true;
        state.at = at;
        state.velocity = 0;
        // Any non-zero velocity: it is what tells the strip it is moving.
        paintRef.current(at, 1);
      },
      release(velocity) {
        const state = spring.current;
        state.held = false;
        state.velocity = reducedMotion() ? 0 : velocity;
        if (reducedMotion()) state.at = state.target;
        if (state.at === state.target && state.velocity === 0) {
          paintRef.current(state.at, 0);
          settle(state.target);
        } else {
          startSpring(state, paintRef, settle);
        }
      },
    }),
    [settle],
  );

  useLayoutEffect(() => {
    const state = spring.current;
    paintRef.current = paint;
    state.target = target;

    // The finger has it. The new target is where it goes once let go.
    if (state.held) {
      paint(state.at, 1);
      return;
    }

    // A reader who asked for less motion gets the strip where it is going.
    if (reducedMotion()) {
      cancelAnimationFrame(state.frame);
      state.frame = 0;
      state.at = target;
      state.velocity = 0;
    }

    state.at = Math.min(Math.max(state.at, target - MAX_LAG), target + MAX_LAG);
    paint(state.at, state.velocity);
    if (state.frame) return;

    if (state.at === target && state.velocity === 0) {
      if (settledAt !== target && !state.restFrame) {
        state.restFrame = requestAnimationFrame(() => {
          state.restFrame = 0;
          setSettledAt(state.target);
        });
      }
      return;
    }
    startSpring(state, paintRef, settle);
  });

  // Zeroed as well as cancelled: the handles double as "already scheduled", and
  // a remount — StrictMode does one on purpose — would otherwise wait forever
  // for frames that were cancelled here.
  useEffect(() => {
    const state = spring.current;
    return () => {
      cancelAnimationFrame(state.frame);
      cancelAnimationFrame(state.restFrame);
      state.frame = 0;
      state.restFrame = 0;
    };
  }, []);

  return { settledAt, hold };
}

type SpringState = {
  at: number;
  velocity: number;
  target: number;
  frame: number;
  last: number;
  restFrame: number;
  held: boolean;
};

/** Runs the spring towards `state.target`, a frame at a time, until it settles. */
function startSpring(
  state: SpringState,
  paint: RefObject<(at: number, velocity: number) => void>,
  settle: (at: number) => void,
) {
  if (state.frame) return;
  cancelAnimationFrame(state.restFrame);
  state.restFrame = 0;

  const tick = (now: number) => {
    // Capped, so a frame that arrives late — a background tab coming back —
    // finishes the motion instead of jumping past it.
    const frame = Math.min((now - state.last) / 1000, 0.1);
    let remaining = frame;
    state.last = now;

    // Small fixed steps keep the integration stable at any frame rate.
    while (remaining > 0) {
      const dt = Math.min(remaining, 1 / 240);
      const force = -SPRING_STIFFNESS * (state.at - state.target) - SPRING_DAMPING * state.velocity;
      state.velocity += force * dt;
      state.at += state.velocity * dt;
      remaining -= dt;
    }

    if (Math.abs(state.at - state.target) < 0.0005 && Math.abs(state.velocity) < 0.005) {
      state.at = state.target;
      state.velocity = 0;
      state.frame = 0;
      settle(state.target);
    } else {
      state.frame = requestAnimationFrame(tick);
    }
    paint.current(state.at, state.velocity);
  };

  state.last = performance.now();
  state.frame = requestAnimationFrame(tick);
}

export type StripHold = {
  /** Where the strip is right now, in slots. */
  position: () => number;
  /** Puts the strip at `at`, in slots, and keeps it there until `release`. */
  move: (at: number) => void;
  /** Lets go, moving at `velocity` slots per second. */
  release: (velocity: number) => void;
};

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
