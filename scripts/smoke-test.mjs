// Sets up and signs in to a freshly started instance the way a browser behind a
// TLS proxy does: `Origin` says https while the app is reached over plain http.
// Creates the Owner, so only point it at a throwaway instance.
//
//   node scripts/smoke-test.mjs http://localhost:3000

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL(process.argv[2] ?? "http://localhost:3000");
const browserOrigin = `https://${base.host}`;
const owner = { email: "smoke@substratum.test", password: "smoke-test-password" };

async function post(path, fields, origin = browserOrigin) {
  return fetch(new URL(path, base), {
    method: "POST",
    headers: { Origin: origin },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await fetch(new URL("/setup", base));
    } catch {
      await sleep(500);
    }
  }
  throw new Error(`Nothing answered at ${base.origin}`);
}

await waitForServer();

const health = await fetch(new URL("/healthz", base));
assert.equal(health.status, 200, `the health check answered ${health.status} before setup`);

// 202 is how a `.data` request reports the redirect that follows success.
const setup = await post("/setup.data", { ...owner, confirm: owner.password });
assert.equal(setup.status, 202, `setup answered ${setup.status}`);

const login = await post("/login.data", owner);
assert.equal(login.status, 202, `sign-in answered ${login.status}`);
const cookie = login.headers.get("set-cookie")?.split(";")[0];
assert.ok(cookie, "sign-in set no session cookie");

const library = await fetch(new URL("/", base), {
  headers: { Cookie: cookie },
  redirect: "manual",
});
assert.equal(library.status, 200, `the library answered ${library.status}`);
assert.match(library.headers.get("content-security-policy") ?? "", /'nonce-/);

const foreign = await post("/login.data", owner, "https://elsewhere.test");
assert.equal(foreign.status, 400, `a cross-site sign-in answered ${foreign.status}`);

console.log("Smoke test passed");
