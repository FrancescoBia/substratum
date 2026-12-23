import { BlockList, isIP } from "node:net";

/** IPv4 ranges that aren't on the public internet (IANA's special-purpose registry). */
const INTERNAL_IPV4: [network: string, prefix: number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT, and Tailscale
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, where cloud metadata lives
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const internal = new BlockList();
// Public IPv6 is a list of what's allowed instead: everything handed out so far
// is inside 2000::/3, so loopback, unique-local and link-local all fall outside.
const publicIpv6 = new BlockList();
publicIpv6.addSubnet("2000::", 3, "ipv6");
// NAT64: how an IPv6-only network reaches an IPv4 address, written in the last
// 32 bits. As public as the address inside it.
publicIpv6.addSubnet("64:ff9b::", 96, "ipv6");
// IPv4-mapped. BlockList already checks these against the IPv4 ranges.
publicIpv6.addSubnet("::ffff:0:0", 96, "ipv6");

for (const [network, prefix] of INTERNAL_IPV4) {
  internal.addSubnet(network, prefix, "ipv4");
  internal.addSubnet(`64:ff9b::${network}`, 96 + prefix, "ipv6");
}
internal.addSubnet("2001::", 23, "ipv6"); // protocol assignments, including Teredo
internal.addSubnet("2001:db8::", 32, "ipv6");
internal.addSubnet("2002::", 16, "ipv6"); // 6to4, which can wrap a private IPv4 address
internal.addSubnet("3fff::", 20, "ipv6");

/**
 * Whether an IP address is anywhere but the public internet: this machine, the
 * network around it, or a reserved range. Anything that isn't an IP address
 * counts as internal, so a mistake here refuses rather than lets through.
 */
export function isInternalAddress(address: string): boolean {
  const ip = address.split("%")[0];
  switch (isIP(ip)) {
    case 4:
      return internal.check(ip, "ipv4");
    case 6:
      return !publicIpv6.check(ip, "ipv6") || internal.check(ip, "ipv6");
    default:
      return true;
  }
}
