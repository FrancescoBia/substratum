import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "substratum-health-"));
  vi.stubEnv("SUBSTRATUM_DATA_DIR", dataDir);
  vi.stubEnv("SUBSTRATUM_SKIP_ENV_FILE", "1");
  vi.stubEnv("S3_BUCKET", "");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true, force: true });
});

test("answers 200 before setup, then 503 without details once the database can't be read", async () => {
  const { loader } = await import("./healthz");
  await import("~/db/index.server");
  const { dbPath } = await import("~/lib/config.server");

  const healthy = loader();
  expect(healthy.status).toBe(200);
  expect(await healthy.text()).toBe("ok");
  expect(healthy.headers.get("Cache-Control")).toBe("no-store");

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await writeFile(dbPath, "x".repeat((await stat(dbPath)).size));
  await rm(`${dbPath}-wal`);

  const broken = loader();
  expect(broken.status).toBe(503);
  expect(await broken.text()).toBe("unavailable");
  expect(log).toHaveBeenCalledOnce();
});
