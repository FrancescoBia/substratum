import { describe, expect, it } from "vitest";
import { originBehindTlsProxy } from "./proxy-origin";

describe("originBehindTlsProxy", () => {
  it.each([
    ["https://example.com", "example.com", "http://example.com"],
    ["https://example.com", "example.com:443", "http://example.com:443"],
    ["https://example.com:8443", "example.com:8443", "http://example.com:8443"],
  ])("restates %s on host %s as %s", (origin, host, expected) => {
    expect(originBehindTlsProxy(origin, host)).toBe(expected);
  });

  it.each([
    ["http://example.com", "example.com"],
    ["https://evil.test", "example.com"],
    ["https://sub.example.com", "example.com"],
    ["https://example.com:8443", "example.com"],
    ["chrome-extension://abcdef", "example.com"],
    ["null", "example.com"],
  ])("leaves %s on host %s alone", (origin, host) => {
    expect(originBehindTlsProxy(origin, host)).toBe(origin);
  });
});
