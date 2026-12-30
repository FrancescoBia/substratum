import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "substratum-config-"));
  vi.resetModules();
  vi.stubEnv("SUBSTRATUM_DATA_DIR", dataDir);
  vi.stubEnv("SUBSTRATUM_SKIP_ENV_FILE", "1");
  vi.stubEnv("S3_BUCKET", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

async function retentionDays(value: string | undefined) {
  vi.stubEnv("SUBSTRATUM_TRASH_RETENTION_DAYS", value);
  return (await import("./config.server")).trashRetentionDays;
}

describe("trashRetentionDays", () => {
  it.each([undefined, "", "  "])("keeps the 30-day default for %j", async (value) => {
    expect(await retentionDays(value)).toBe(30);
  });

  it.each([
    ["7", 7],
    ["0", 0],
  ])("uses %j when it's set", async (value, days) => {
    expect(await retentionDays(value)).toBe(days);
  });

  it.each(["-1", "a week"])("refuses %j", async (value) => {
    await expect(retentionDays(value)).rejects.toThrow("SUBSTRATUM_TRASH_RETENTION_DAYS");
  });
});
