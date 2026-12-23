import * as argon2 from "@node-rs/argon2";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { credentialsMatch, hashPassword } from "./password.server";

vi.mock("@node-rs/argon2", { spy: true });

const password = "correct horse battery";
const owner = { email: "owner@test.invalid", passwordHash: await hashPassword(password) };

beforeEach(() => {
  vi.mocked(argon2.verify).mockClear();
});

describe("credentialsMatch", () => {
  it("accepts only the right email with the right password", async () => {
    expect(await credentialsMatch(owner, owner.email, password)).toBe(true);
    expect(await credentialsMatch(owner, owner.email, "wrong")).toBe(false);
    expect(await credentialsMatch(owner, "someone@test.invalid", password)).toBe(false);
    expect(await credentialsMatch(owner, "", "")).toBe(false);
  });

  it("does the same hashing for an unknown email as for a wrong password", async () => {
    await credentialsMatch(owner, owner.email, "wrong");
    await credentialsMatch(owner, "someone@test.invalid", "wrong");
    expect(vi.mocked(argon2.verify).mock.calls).toEqual([
      [owner.passwordHash, "wrong"],
      [owner.passwordHash, "wrong"],
    ]);
  });
});
