import type { APIRequestContext, Browser } from "@playwright/test";
import { OWNER, STORAGE_STATE } from "./helpers";
import { expect, test } from "./test";

async function signIn(request: APIRequestContext, email: string, password: string) {
  const response = await request.post("/login", { form: { email, password }, maxRedirects: 0 });
  const cookies = response.headers()["set-cookie"] ?? "";
  return { status: response.status(), signedIn: cookies.includes("session="), response };
}

/**
 * The browser auth.setup.ts signed in with, once its session is gone. Without
 * that, /login redirects to the library whatever the password.
 */
async function knownBrowser(browser: Browser) {
  const context = await browser.newContext({ storageState: STORAGE_STATE });
  await context.clearCookies({ name: "session" });
  return context;
}

test("guessing passwords is refused, but not for a browser that has signed in before", async ({
  browser,
}) => {
  const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const known = await knownBrowser(browser);
  try {
    // Up to six, because a retry finds the server still counting the last run.
    let refused = await signIn(stranger.request, "someone@test.invalid", "not-the-password");
    for (let attempt = 1; attempt < 6 && refused.status !== 429; attempt++) {
      expect(refused.status).toBe(400);
      refused = await signIn(stranger.request, "someone@test.invalid", "not-the-password");
    }
    expect(refused.status).toBe(429);
    expect(Number(refused.response.headers()["retry-after"])).toBeGreaterThan(0);

    // Even the right password waits, or guessing could simply carry on.
    expect(await signIn(stranger.request, OWNER.email, OWNER.password)).toMatchObject({
      status: 429,
      signedIn: false,
    });

    const page = await stranger.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(OWNER.email);
    await page.getByLabel("Password", { exact: true }).fill(OWNER.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      /^Too many failed sign-ins\. Try again in \d+ (second|minute)s?\.$/,
    );

    expect(await signIn(known.request, OWNER.email, OWNER.password)).toMatchObject({
      status: 302,
      signedIn: true,
    });
  } finally {
    await stranger.close();
    await known.close();
  }
});

test("signing in clears that browser's failed attempts", async ({ browser }) => {
  const known = await knownBrowser(browser);
  try {
    for (let round = 0; round < 2; round++) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const { status } = await signIn(known.request, OWNER.email, "not-the-password");
        expect(status).toBe(400);
      }
      const { signedIn } = await signIn(known.request, OWNER.email, OWNER.password);
      expect(signedIn).toBe(true);
      await known.clearCookies({ name: "session" });
    }
  } finally {
    await known.close();
  }
});
