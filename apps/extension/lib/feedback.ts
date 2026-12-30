/**
 * The badge and notifications: how the background worker tells the Owner what
 * happened. Success is quiet (a ✓ that fades), failure is loud (a
 * notification), so a save is never silently lost.
 */

let working = 0;
let recording = false;
let keepAlive: ReturnType<typeof setInterval> | undefined;
let clearBadge: ReturnType<typeof setTimeout> | undefined;

/**
 * Marks a save as under way until the returned function is called with its
 * outcome badge.
 *
 * A video can take the instance a while — download, probe, store — and Chrome
 * stops a worker that goes 30s without an extension event or API call, taking
 * the outcome with it. A cheap API call every 20s resets that clock. (A slow
 * response is the other way to be stopped; the instance starts answering
 * within 10s to avoid it.) The badge says a save is under way meanwhile, so a
 * long one doesn't look like nothing happened.
 */
export function startWorking(): (text: string, color: string) => void {
  working++;
  keepAlive ??= setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  setBadge("…", "#6b7280");

  let finished = false;
  return (text, color) => {
    if (finished) return;
    finished = true;
    working--;
    if (working === 0) {
      clearInterval(keepAlive);
      keepAlive = undefined;
    }
    flashBadge(text, color);
  };
}

/** While a recording runs, the badge comes back to REC whenever it's free. */
export function setRecordingBadge(on: boolean): void {
  recording = on;
  restoreBadge();
}

/** Quiet success signal — no popup when things simply work. */
export function flashBadge(text: string, color: string): void {
  setBadge(text, color);
  clearBadge = setTimeout(restoreBadge, 2500);
}

function restoreBadge(): void {
  if (working > 0) setBadge("…", "#6b7280");
  else if (recording) setBadge("REC", "#dc2626");
  else setBadge("", "#6b7280");
}

function setBadge(text: string, color: string): void {
  clearTimeout(clearBadge);
  void browser.action.setBadgeText({ text });
  void browser.action.setBadgeBackgroundColor({ color });
}

/** Failures are loud, so a save is never silently lost. */
export function notify(title: string, message: string): void {
  void browser.notifications.create({
    type: "basic",
    iconUrl: browser.runtime.getURL("/icon/128.png"),
    title,
    message,
  });
}
