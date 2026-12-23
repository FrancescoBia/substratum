import { afterEach, beforeEach, expect, it, vi } from "vitest";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let startSignIn: (browserId: string | null) => number;
let signInSucceeded: (browserId: string | null) => void;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ startSignIn, signInSucceeded } = await import("./sign-in-limit.server"));
});

afterEach(() => vi.useRealTimers());

function fail(times: number, browserId: string | null = null) {
  for (let i = 0; i < times; i++) expect(startSignIn(browserId)).toBe(0);
}

it("allows five attempts, then makes the next one wait", () => {
  fail(5);
  expect(startSignIn(null)).toBe(30 * SECOND);
  vi.advanceTimersByTime(29 * SECOND);
  expect(startSignIn(null)).toBe(1 * SECOND);
  vi.advanceTimersByTime(1 * SECOND);
  expect(startSignIn(null)).toBe(0);
});

it("doubles the wait with each failure, up to 15 minutes", () => {
  fail(5);
  const waits = Array.from({ length: 7 }, () => {
    const wait = startSignIn(null);
    vi.advanceTimersByTime(wait);
    fail(1);
    return wait / SECOND;
  });
  expect(waits).toEqual([30, 60, 120, 240, 480, 900, 900]);
});

it("doesn't lengthen the wait when someone keeps trying during it", () => {
  fail(5);
  for (let i = 0; i < 100; i++) startSignIn(null);
  expect(startSignIn(null)).toBe(30 * SECOND);
});

it("starts over after a successful sign-in", () => {
  fail(4);
  signInSucceeded(null);
  fail(5);
  expect(startSignIn(null)).toBeGreaterThan(0);
});

it("starts over after an hour without an attempt", () => {
  fail(5);
  vi.advanceTimersByTime(60 * MINUTE);
  fail(5);
  expect(startSignIn(null)).toBe(30 * SECOND);
});

it("lets a browser that has signed in before through while strangers wait", () => {
  fail(5);
  expect(startSignIn(null)).toBeGreaterThan(0);
  expect(startSignIn("laptop")).toBe(0);
});

it("limits each known browser on its own", () => {
  fail(5, "laptop");
  expect(startSignIn("laptop")).toBe(30 * SECOND);
  expect(startSignIn("phone")).toBe(0);
  expect(startSignIn(null)).toBe(0);
});

it("a known browser signing in doesn't clear the strangers' count", () => {
  fail(5);
  fail(1, "laptop");
  signInSucceeded("laptop");
  expect(startSignIn(null)).toBeGreaterThan(0);
});
