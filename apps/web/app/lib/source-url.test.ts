import { describe, expect, it } from "vitest";
import { normalizeSourceUrl } from "./source-url";

describe("normalizeSourceUrl", () => {
  it("keeps blank as blank", () => {
    expect(normalizeSourceUrl("   ")).toBe("");
  });

  it("keeps http and https URLs", () => {
    expect(normalizeSourceUrl(" https://example.com/a?b=1 ")).toBe("https://example.com/a?b=1");
    expect(normalizeSourceUrl("http://example.com")).toBe("http://example.com/");
  });

  it("assumes https when the scheme is missing", () => {
    expect(normalizeSourceUrl("example.com/page")).toBe("https://example.com/page");
    expect(normalizeSourceUrl("www.example.com:8080/x")).toBe("https://www.example.com:8080/x");
  });

  it("rejects other schemes and non-addresses", () => {
    expect(normalizeSourceUrl("ftp://example.com")).toBeNull();
    expect(normalizeSourceUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeSourceUrl("mailto:me@example.com")).toBeNull();
    expect(normalizeSourceUrl("hello")).toBeNull();
    expect(normalizeSourceUrl("not a url")).toBeNull();
  });
});
