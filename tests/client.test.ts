// The Canvas client: many requests asked for at once are sent at most MAX_IN_FLIGHT at a time, and
// every caller still gets its own answer.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { CanvasClient, MAX_IN_FLIGHT } from "../server/canvas/client.ts";

test("asking for many things at once keeps at most MAX_IN_FLIGHT requests going", async () => {
  let inFlight = 0;
  let most = 0;
  const server = http.createServer((req, res) => {
    inFlight++;
    most = Math.max(most, inFlight);
    setTimeout(() => {
      inFlight--;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: Number(req.url!.split("/").pop()) }));
    }, 20);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const client = new CanvasClient(`http://127.0.0.1:${(server.address() as { port: number }).port}`, "t");
    const ids = Array.from({ length: 40 }, (_, i) => i + 1);
    const got = await Promise.all(ids.map((id) => client.get<{ id: number }>(`/files/${id}`)));
    assert.deepEqual(
      got.map((g) => g.id),
      ids,
    );
    assert.equal(most, MAX_IN_FLIGHT);
  } finally {
    server.close();
  }
});
