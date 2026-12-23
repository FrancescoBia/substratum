import { describe, expect, it } from "vitest";
import { isInternalAddress } from "./internal-address.server";

describe("isInternalAddress", () => {
  it.each([
    ["loopback", "127.0.0.1"],
    ["loopback, further in", "127.255.255.254"],
    ["unspecified", "0.0.0.0"],
    ["private 10/8", "10.0.0.1"],
    ["private 172.16/12, first", "172.16.0.0"],
    ["private 172.16/12, last", "172.31.255.255"],
    ["private 192.168/16", "192.168.1.10"],
    ["cloud metadata", "169.254.169.254"],
    ["carrier-grade NAT", "100.64.0.1"],
    ["benchmarking", "198.19.249.2"],
    ["multicast", "224.0.0.1"],
    ["broadcast", "255.255.255.255"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unspecified", "::"],
    ["IPv6 link-local", "fe80::1"],
    ["IPv6 link-local with a zone", "fe80::1%en0"],
    ["IPv6 unique-local", "fd00:ec2::254"],
    ["IPv6 multicast", "ff02::1"],
    ["IPv6 documentation", "2001:db8::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped private, in hex", "::ffff:c0a8:10a"],
    ["IPv4-compatible loopback", "::127.0.0.1"],
    ["NAT64 around a private address", "64:ff9b::10.0.0.1"],
    ["NAT64 for local use", "64:ff9b:1::1"],
    ["6to4 around a private address", "2002:c0a8:0101::1"],
    ["not an address", "localhost"],
    ["empty", ""],
  ])("refuses %s (%s)", (_name, address) => {
    expect(isInternalAddress(address)).toBe(true);
  });

  it.each([
    "1.1.1.1",
    "8.8.8.8",
    "100.63.255.255",
    "100.128.0.0",
    "172.15.255.255",
    "172.32.0.0",
    "192.167.255.255",
    "192.169.0.0",
    "223.255.255.255",
    "2606:4700:4700::1111",
    "2a00:1450:4001:80b::200e",
    "::ffff:8.8.8.8",
    "64:ff9b::8.8.8.8",
  ])("lets %s through", (address) => {
    expect(isInternalAddress(address)).toBe(false);
  });
});
