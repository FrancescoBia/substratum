import { test as base, expect, type BrowserContext } from "@playwright/test";

export { expect };

const REPORT = "Blocked by Content-Security-Policy:";

/** Fails any test during which a page asked for something the policy blocks. */
export const test = base.extend<{ noPolicyViolations: void }>({
  noPolicyViolations: [
    async ({ browser, context }, use) => {
      const violations: string[] = [];
      const watch = async (watched: BrowserContext) => {
        watched.on("console", (message) => {
          if (message.text().startsWith(REPORT)) violations.push(message.text());
        });
        await watched.addInitScript((report) => {
          document.addEventListener("securitypolicyviolation", (event) => {
            console.error(report, event.effectiveDirective, event.blockedURI, location.href);
          });
        }, REPORT);
      };

      await watch(context);
      // Tests that need a visitor or a second browser open their own context.
      const { newContext } = browser;
      browser.newContext = async (options) => {
        const opened = await newContext.call(browser, options);
        await watch(opened);
        return opened;
      };

      await use();

      browser.newContext = newContext;
      expect(violations).toEqual([]);
    },
    { auto: true },
  ],
});
