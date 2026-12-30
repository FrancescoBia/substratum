import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "substratum-capture-upload-"));
  vi.stubEnv("SUBSTRATUM_DATA_DIR", dataDir);
  vi.stubEnv("SUBSTRATUM_SKIP_ENV_FILE", "1");
  vi.stubEnv("S3_BUCKET", "");
  vi.stubEnv("SUBSTRATUM_EXTENSION_ID", "");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true, force: true });
});

test("turns another extension away before reading the session or the upload", async () => {
  const { action } = await import("./api.capture.upload");
  const form = new FormData();
  form.set("sourcePageUrl", "https://example.com/");
  form.set("files", new Blob(["x"], { type: "image/png" }), "a.png");
  const request = new Request("http://instance/api/capture/upload", {
    method: "POST",
    headers: { Origin: "chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh" },
    body: form,
  });

  const response = await action({ request } as Parameters<typeof action>[0]);

  expect(response.status).toBe(403);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect(request.bodyUsed).toBe(false);
});
