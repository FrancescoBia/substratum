/** Attempts allowed before the first wait. */
const FREE_ATTEMPTS = 5;
/** The first wait. It doubles with each failure after that. */
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 15 * 60_000;
/** How long without an attempt until earlier failures are forgotten. */
const FORGET_AFTER_MS = 60 * 60_000;

/** Every browser that has never signed in, counted together. */
const STRANGERS = "strangers";

type Count = { failures: number; lastAt: number; blockedUntil: number };

/** In memory, because an instance is a single process. A restart clears it. */
const counts = new Map<string, Count>();

/**
 * Asks to try a password, and returns how many milliseconds to wait first: 0
 * means go ahead.
 *
 * `browserId` is the id of a browser that has signed in before, or null. Those
 * browsers have a count each, so someone guessing passwords can't lock the owner
 * out of one. Everyone else shares a count, because the address a request comes
 * from is no help: behind a proxy it's the proxy's, and a forwarded one can be
 * made up.
 *
 * The attempt counts as failed until `signInSucceeded` says otherwise. Counting
 * it only once the password turned out wrong would let any number of requests
 * sent at the same moment through.
 */
export function startSignIn(browserId: string | null): number {
  const key = browserId ?? STRANGERS;
  const now = Date.now();

  let count = counts.get(key);
  if (count && now - count.lastAt >= FORGET_AFTER_MS) count = undefined;
  if (count && now < count.blockedUntil) return count.blockedUntil - now;

  const failures = (count?.failures ?? 0) + 1;
  const wait =
    failures < FREE_ATTEMPTS
      ? 0
      : Math.min(FIRST_WAIT_MS * 2 ** (failures - FREE_ATTEMPTS), LONGEST_WAIT_MS);
  counts.set(key, { failures, lastAt: now, blockedUntil: now + wait });
  return 0;
}

export function signInSucceeded(browserId: string | null): void {
  counts.delete(browserId ?? STRANGERS);
}
