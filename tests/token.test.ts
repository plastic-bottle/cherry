// The access token's expiry: finding it in Canvas's list, and when to warn.
import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { tokenNotice } from "../shared/tokenNotice.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-token-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { startFakeCanvas, FAKE_TOKEN } = await import("../scripts/fake-canvas.ts");
const { CanvasClient } = await import("../server/canvas/client.ts");
const { checkToken, markTokenRejected, markTokenAccepted, matchToken, tokenStatus } = await import("../server/canvas/token.ts");
const { getSettings, updateSettings } = await import("../server/settings.ts");

const DAY = 86400_000;
let server: Server;
let base = "";

before(async () => {
  server = await startFakeCanvas(0);
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  updateSettings({ canvasUrl: base, canvasToken: FAKE_TOKEN });
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("the app's token is the one whose hint it starts with (after the shard prefix)", () => {
  const list = [
    { id: 1, token_hint: "Ab3dE", expires_at: "2026-12-01T00:00:00Z" },
    { id: 2, token_hint: "Zz9yX", expires_at: null },
  ];
  assert.equal(matchToken(list, "1234~Ab3dEfghijkl")?.id, 1);
  assert.equal(matchToken(list, "Zz9yXwvut")?.id, 2);
  assert.equal(matchToken(list, "1234~Qqqqqqq"), null);
  assert.equal(matchToken([...list, { id: 3, token_hint: "Ab3dE", expires_at: null, workflow_state: "deleted" }], "1~Ab3dEx")?.id, 1, "deleted tokens don't count");
});

test("warn from 14 days before, and once expired or refused", () => {
  const now = new Date(2026, 10, 5, 12, 0).getTime();
  const t = (expiresAt: number | null, rejectedAt: number | null = null) => ({ expiresAt, source: "canvas" as const, rejectedAt, checkedAt: now });
  assert.equal(tokenNotice(null, now), null);
  assert.equal(tokenNotice(t(null), now), null, "never expires");
  assert.equal(tokenNotice(t(now + 30 * DAY), now), null);
  const soon = tokenNotice(t(now + 5 * DAY), now)!;
  assert.equal(soon.level, "warn");
  assert.match(soon.text, /expires in 5 days/);
  assert.match(tokenNotice(t(now + DAY), now)!.text, /expires tomorrow/);
  assert.match(tokenNotice(t(now + 3600_000), now)!.text, /expires today/);
  const expired = tokenNotice(t(now - DAY), now)!;
  assert.equal(expired.level, "error");
  assert.match(expired.text, /expired on/);
  assert.equal(tokenNotice(t(now + 30 * DAY, now), now)?.level, "error", "a refused token is an error even if its date is far off");
  assert.notEqual(soon.key, expired.key, "dismissing the warning doesn't hide the expiry");
});

test("asks Canvas when the token expires", async () => {
  await checkToken(new CanvasClient(base, FAKE_TOKEN), FAKE_TOKEN);
  const s = tokenStatus(getSettings())!;
  assert.equal(s.source, "canvas");
  assert.ok(s.expiresAt && Math.abs(s.expiresAt - (Date.now() + 5 * DAY)) < 60_000, "five days from now, as the fake Canvas says");
  assert.equal(tokenNotice(s)?.level, "warn");
});

test("a refused token is noted until Canvas accepts it again", () => {
  markTokenRejected(FAKE_TOKEN);
  assert.ok(tokenStatus(getSettings())!.rejectedAt);
  assert.equal(tokenNotice(tokenStatus(getSettings()))?.level, "error");
  markTokenAccepted(FAKE_TOKEN);
  assert.equal(tokenStatus(getSettings())!.rejectedAt, null);
});

test("checking a token Canvas refuses marks it refused, rather than 'expiry unknown'", async () => {
  const bad = "1~not-a-real-token";
  updateSettings({ canvasToken: bad });
  await checkToken(new CanvasClient(base, bad), bad);
  const s = tokenStatus(getSettings())!;
  assert.ok(s.rejectedAt, "refused");
  assert.equal(tokenNotice(s)?.level, "error");
  // Checking again doesn't clear it.
  await checkToken(new CanvasClient(base, bad), bad);
  assert.ok(tokenStatus(getSettings())!.rejectedAt);
  updateSettings({ canvasToken: FAKE_TOKEN });
});

test("a date entered by hand is used when Canvas doesn't say, and is dropped with the token", async () => {
  updateSettings({ canvasToken: "other-token-not-known-to-canvas" });
  const when = Date.now() + 3 * DAY;
  updateSettings({ tokenExpiresAt: when });
  let s = tokenStatus(getSettings())!;
  assert.equal(s.source, "user");
  assert.equal(s.expiresAt, when);
  updateSettings({ canvasToken: FAKE_TOKEN });
  assert.equal(getSettings().tokenExpiresAt, null, "a new token clears the old date");
  assert.equal(tokenStatus(getSettings())!.source, null, "unknown until it's checked");
  await checkToken(new CanvasClient(base, FAKE_TOKEN), FAKE_TOKEN);
  s = tokenStatus(getSettings())!;
  assert.equal(s.source, "canvas");
  assert.equal(s.rejectedAt, null);
});
