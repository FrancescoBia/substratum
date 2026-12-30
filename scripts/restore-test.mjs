// Backs up a filled library and restores it into a new one, by running the
// commands from the "Backing up" and "Restoring" sections of docs/self-hosting.md
// as written, on the compose file from the README's quickstart.
// Everything it creates is in its own Compose projects, removed at the end.
//
//   node scripts/restore-test.mjs <image>

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const image = process.argv[2];
assert.ok(image, "Usage: node scripts/restore-test.mjs <image>");

const picture = readFileSync(new URL("../apps/extension/public/icon/128.png", import.meta.url));
const base = "http://localhost:4677";
const owner = { email: "restore@substratum.test", password: "restore-test-password" };
const BACKUP = "substratum-backup.tar.gz";

/** The first code block of a language under a heading in one of the docs. */
function fromDocs(file, heading, language) {
  const doc = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const start = doc.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `${file} has no "${heading}" section`);
  const block = doc.slice(start).match(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``));
  assert.ok(block, `"${heading}" has no ${language} block`);
  return block[1];
}

function machine(name) {
  const cwd = mkdtempSync(join(tmpdir(), `substratum-${name}-`));
  const env = { ...process.env, COMPOSE_PROJECT_NAME: `substratum-${name}-${process.pid}` };
  const compose = fromDocs("README.md", "## Quickstart (self-hosting)", "yaml");
  writeFileSync(join(cwd, "docker-compose.yml"), compose.replace(/image: .*/, `image: ${image}`));
  const run = (command) =>
    execFileSync("bash", ["-euo", "pipefail", "-c", command], {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  return {
    cwd,
    run,
    remove() {
      run("docker compose down --volumes");
      rmSync(cwd, { recursive: true });
    },
  };
}

async function ready() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await fetch(`${base}/api/session`).catch(() => null);
    if (response?.ok) return;
    await sleep(500);
  }
  throw new Error(`Nothing answered at ${base}`);
}

async function call(path, { cookie, body } = {}) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { Origin: base, ...(cookie && { Cookie: cookie }) },
    body: body && !(body instanceof FormData) ? new URLSearchParams(body) : body,
    redirect: "manual",
  });
  assert.ok(response.status < 400, `${path} answered ${response.status}`);
  return response;
}

async function signIn() {
  const response = await call("/login", { body: owner });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  const session = await (await call("/api/session", { cookie })).json();
  assert.equal(session.authenticated, true, "sign-in failed");
  return cookie;
}

async function fill({ run }) {
  await call("/setup", { body: { ...owner, confirm: owner.password } });
  const cookie = await signIn();
  const board = await (
    await call("/boards", { cookie, body: { intent: "create", name: "Restored" } })
  ).json();
  const { slug } = await (
    await call("/boards", { cookie, body: { intent: "publish", boardId: board.id } })
  ).json();
  for (let n = 0; n < 2; n++) {
    const body = new FormData();
    body.append("boardId", board.id);
    body.append("files", new Blob([picture], { type: "image/png" }), `picture-${n}.png`);
    await call("/upload", { cookie, body });
  }
  const [kept, trashed] = contents({ run }).tables.images;
  await call(`/image/${kept.id}`, { cookie, body: { intent: "set-note", note: "Keep me" } });
  await call(`/image/${trashed.id}`, { cookie, body: { intent: "trash" } });
  return { slug, kept: kept.id };
}

/** Every row but the sessions, and a checksum of every stored file. */
function contents({ run }) {
  const dump = `
    const db = require("better-sqlite3")("/data/library.db", { readonly: true });
    const names = db.prepare("select name from sqlite_master where type = ? order by 1");
    const tables = names.pluck().all("table").filter((name) => name !== "sessions");
    const rows = (name) => db.prepare("select * from " + name).all();
    console.log(JSON.stringify(Object.fromEntries(tables.map((name) => [name, rows(name)]))));`;
  return {
    tables: JSON.parse(run(`docker compose exec -T app node -e '${dump}'`)),
    files: run(
      `docker compose exec -T app sh -c 'find /data/images /data/secret.key -type f | sort | xargs sha256sum'`,
    ),
  };
}

const backUp = fromDocs("docs/self-hosting.md", "### Backing up", "bash");
const restore = fromDocs("docs/self-hosting.md", "### Restoring", "bash");
const original = machine("backup");
const restored = machine("restore");
try {
  original.run("docker compose up -d");
  await ready();
  const { slug, kept } = await fill(original);
  const before = contents(original);
  assert.ok(before.files.includes("/original."), "no images were stored");

  original.run(backUp);
  original.run("docker compose stop app");

  copyFileSync(join(original.cwd, BACKUP), join(restored.cwd, BACKUP));
  restored.run(restore);
  await ready();

  assert.deepEqual(contents(restored), before);
  const cookie = await signIn();
  await call(`/img/${kept}/original`, { cookie });
  await call(`/board/${slug}`);

  // Onto a library that's already there, it has to refuse rather than mix them.
  restored.run("docker compose stop app");
  assert.throws(() => restored.run(restore), /File exists/);

  console.log("Restore test passed");
} catch (error) {
  for (const { run } of [original, restored]) console.error(run("docker compose logs app"));
  throw error;
} finally {
  original.remove();
  restored.remove();
}
