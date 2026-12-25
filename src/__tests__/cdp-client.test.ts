// @vitest-environment node
import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { createCdpTarget } from "../cli/browser/cdp-client";

it("gives up on a DevTools endpoint that never answers", async () => {
  const server = http.createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const gaveUp = createCdpTarget(port, 100).then(
      () => "answered",
      () => "gave up",
    );
    const tooLate = new Promise((resolve) => setTimeout(resolve, 5_000, "still waiting"));
    expect(await Promise.race([gaveUp, tooLate])).toBe("gave up");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
