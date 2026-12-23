import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as internalAddress from "./internal-address.server";
import { downloadSource } from "./source-download.server";

vi.mock("node:dns", { spy: true });
vi.mock("./internal-address.server", { spy: true });

const REFUSED = {
  ok: false,
  code: "fetch-failed",
  message: expect.stringContaining("private network"),
};

let dir: string;
let path: string;
let servers: Server[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "substratum-download-"));
  path = join(dir, "file");
  servers = [];
});

afterEach(async () => {
  vi.resetAllMocks();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A site on one loopback address, and how many requests have reached it. */
async function serve(host: "127.0.0.1" | "::1", listener?: RequestListener) {
  const handler = vi.fn<RequestListener>(listener ?? ((_, response) => response.end("bytes")));
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return { port: (server.address() as AddressInfo).port, handler };
}

/** Both test sites are on loopback, so one of them has to pass for public. */
function treatAsPublic(address: string) {
  vi.mocked(internalAddress.isInternalAddress).mockImplementation((ip) => ip !== address);
}

function resolveTo(...answers: string[][]) {
  const lookup = vi.mocked(dns.lookup) as unknown as ReturnType<typeof vi.fn>;
  lookup.mockClear();
  let call = 0;
  lookup.mockImplementation((_host: string, _options: object, callback: Function) => {
    const addresses = answers[Math.min(call++, answers.length - 1)];
    callback(
      null,
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );
  });
  return lookup;
}

describe("downloadSource and internal addresses", () => {
  it.each(["127.0.0.1", "2130706433", "[::ffff:127.0.0.1]", "localhost"])(
    "refuses %s before connecting",
    async (host) => {
      const site = await serve("127.0.0.1");
      expect(await downloadSource(`http://${host}:${site.port}/a.png`, "", path)).toEqual(REFUSED);
      expect(site.handler).not.toHaveBeenCalled();
    },
  );

  it("refuses over https too", async () => {
    const site = await serve("127.0.0.1");
    expect(await downloadSource(`https://127.0.0.1:${site.port}/a.png`, "", path)).toEqual(REFUSED);
    expect(await downloadSource(`https://localhost:${site.port}/a.png`, "", path)).toEqual(REFUSED);
  });

  it("refuses a hostname if any of its addresses is internal", async () => {
    treatAsPublic("::1");
    const site = await serve("::1");
    resolveTo(["::1", "127.0.0.1"]);
    expect(await downloadSource(`http://site.test:${site.port}/a.png`, "", path)).toEqual(REFUSED);
    expect(site.handler).not.toHaveBeenCalled();
  });

  it.each(["127.0.0.1", "localhost"])("refuses a public URL redirecting to %s", async (host) => {
    treatAsPublic("::1");
    const target = await serve("127.0.0.1");
    const site = await serve("::1", (_, response) => {
      response.writeHead(302, { Location: `http://${host}:${target.port}/secret` }).end();
    });
    resolveTo(["127.0.0.1"]);

    expect(await downloadSource(`http://[::1]:${site.port}/a.png`, "", path)).toEqual(REFUSED);
    expect(site.handler).toHaveBeenCalledOnce();
    expect(target.handler).not.toHaveBeenCalled();
  });

  it("connects to the address it checked, even if DNS then changes its answer", async () => {
    treatAsPublic("::1");
    const site = await serve("::1");
    const lookup = resolveTo(["::1"], ["127.0.0.1"]);

    expect(await downloadSource(`http://site.test:${site.port}/a.png`, "", path)).toEqual({
      ok: true,
      size: 5,
    });
    expect(lookup).toHaveBeenCalledOnce();
    expect(readFileSync(path, "utf8")).toBe("bytes");
  });

  it("allows them when told to, and still follows redirects", async () => {
    const target = await serve("127.0.0.1");
    const site = await serve("127.0.0.1", (_, response) => {
      response.writeHead(302, { Location: `http://127.0.0.1:${target.port}/b.png` }).end();
    });
    const page = "http://page.test/gallery";
    const url = `http://127.0.0.1:${site.port}/a.png`;

    expect(await downloadSource(url, page, path, { allowInternal: true })).toEqual({
      ok: true,
      size: 5,
    });
    expect(site.handler.mock.calls[0][0].headers).toMatchObject({
      referer: page,
      "user-agent": "node",
    });
  });

  it("still reports an unreachable site as a failed download", async () => {
    resolveTo([]).mockImplementation((_host: string, _options: object, callback: Function) =>
      callback(new Error("ENOTFOUND")),
    );
    expect(await downloadSource("http://gone.test/a.png", "", path)).toEqual({
      ok: false,
      code: "fetch-failed",
      message: "Couldn't download that file.",
    });
  });
});
