/**
 * The "Try beta features" switch on the options page. Off by default; nothing
 * a beta feature adds runs while it's off.
 *
 * In the beta now: screenshots and recordings of the visible tab, from a popup
 * that takes over the toolbar icon. Recording needs `tabCapture`, whose install
 * warning would disable the extension for everyone on update, so it is an
 * optional permission asked for when the beta is switched on.
 */

const STORAGE_KEY = "betaFeatures";

/** Bundle path WXT gives entrypoints/capture/index.html. */
const POPUP = "capture.html";

const BETA_PERMISSIONS = { permissions: ["tabCapture" as const] };

export async function isBetaOn(): Promise<boolean> {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY] === true;
}

/**
 * Must be called from a user gesture, before any await, since switching on
 * asks for the beta's permissions. Resolves to whether the beta is now on.
 */
export async function setBetaOn(on: boolean): Promise<boolean> {
  if (on) {
    if (!(await browser.permissions.request(BETA_PERMISSIONS))) return false;
  } else {
    await browser.permissions.remove(BETA_PERMISSIONS);
  }
  await browser.storage.local.set({ [STORAGE_KEY]: on });
  return on;
}

/** Points the toolbar icon at the popup or back at the overlay toggle. */
export async function applyBeta(): Promise<void> {
  const on = await isBetaOn();
  await browser.action.setPopup({ popup: on ? POPUP : "" });
  await browser.action.setTitle({
    title: on ? "Substratum" : "Substratum — click to see through overlays on this site",
  });
}

export function onBetaChanged(listener: () => void): () => void {
  const handler = (changes: Record<string, unknown>, area: string) => {
    if (area === "local" && STORAGE_KEY in changes) listener();
  };
  browser.storage.onChanged.addListener(handler);
  return () => browser.storage.onChanged.removeListener(handler);
}
