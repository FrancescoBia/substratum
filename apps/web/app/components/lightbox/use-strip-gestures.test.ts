import { describe, expect, it } from "vitest";
import { swipeStep } from "./use-strip-gestures";

describe("swipeStep", () => {
  it("steps once the finger has moved far enough, either way", () => {
    expect(swipeStep({ slots: 0.5, velocity: 0, index: 2, total: 5 })).toBe(1);
    expect(swipeStep({ slots: -0.5, velocity: 0, index: 2, total: 5 })).toBe(-1);
    expect(swipeStep({ slots: 0.2, velocity: 0, index: 2, total: 5 })).toBe(0);
  });

  it("steps on a flick however short", () => {
    expect(swipeStep({ slots: 0.05, velocity: -0.6, index: 2, total: 5 })).toBe(1);
    expect(swipeStep({ slots: -0.05, velocity: 0.6, index: 2, total: 5 })).toBe(-1);
  });

  it("goes nowhere past either end", () => {
    expect(swipeStep({ slots: -1, velocity: 0, index: 0, total: 5 })).toBe(0);
    expect(swipeStep({ slots: 1, velocity: -1, index: 4, total: 5 })).toBe(0);
  });

  // The strip still trailing a step it was just given: a whole swipe from
  // there must step again, even though it leaves the strip only a little past
  // the open image.
  it("counts a whole swipe started mid-glide as a whole swipe", () => {
    expect(swipeStep({ slots: 1, velocity: 0, index: 2, total: 5 })).toBe(1);
  });
});
