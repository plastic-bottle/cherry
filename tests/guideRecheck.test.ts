// Checking a done study guide again: the same proofreading passes as when it was written, run on the
// saved guide against its synced sources, with the AI's conversations stood in for.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import type { JobEvent } from "../core/shared/types.ts";
import type { Guide } from "../shared/types.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-recheck-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { startFakeCanvas, FAKE_TOKEN } = await import("../scripts/fake-canvas.ts");
const { Job, getJob, subscribe } = await import("../core/server/jobs.ts");
const { runSync } = await import("../server/canvas/sync.ts");
const { getSettings, syncDir, updateSettings } = await import("../server/settings.ts");
const { recheckGuide } = await import("../server/ai/guide.ts");
const { readGuide, writeGuide } = await import("../server/store.ts");

let server: Server;

before(async () => {
  server = await startFakeCanvas(0);
  updateSettings({ canvasUrl: `http://localhost:${(server.address() as { port: number }).port}`, canvasToken: FAKE_TOKEN });
  await runSync(new Job("sync", "sync", "Sync"), getSettings(), syncDir());
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ended = (jobId: string) =>
  new Promise<JobEvent>((resolve) => subscribe(getJob(jobId)!, (e) => (e.type === "done" || e.type === "failed" || e.type === "cancelled") && resolve(e)));

const GONE = { id: "f999999", name: "Old notes.pdf" };

test("checking a done guide again fixes the saved guide in the same capped passes, keeping the rest of it", async () => {
  const guide: Guide = {
    id: "2026-12-01-abc123",
    title: "Vectors",
    createdAt: 1,
    courseIds: [101],
    docs: [{ id: "f5001", name: "Lecture 01 - Vectors.pdf" }, GONE],
    state: "done",
    model: "claude",
    instructions: "Worked examples.",
    markdown: "# Vectors\n\nA vector has three components.\n",
    review: { passes: [{ fixes: [], edits: 0 }] },
    stats: { apiCalls: 4, inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, durationMs: 60_000 },
    stages: [{ step: "write", conversations: 1, ms: 50_000, busyMs: 50_000, writingMs: 9_000, outputTokens: 20 }],
    archived: true,
  };
  writeGuide(guide);

  // Every pass finds something more to fix, so the passes run out; each fix is checked and kept.
  const told: string[] = [];
  const info = recheckGuide(guide.id, {
    proofread: async (run, _hooks, pass) => {
      told.push(run.material);
      const find = run.draft.markdown.trimEnd().split("\n").pop()!;
      const replace = `${find} (pass ${pass})`;
      run.draft.markdown = run.draft.markdown.replace(find, replace);
      run.draft.changes.push({ find, replace });
      run.saved?.();
      return [`fix ${pass}`];
    },
    checkFixes: async () => [],
  });
  assert.equal(readGuide(guide.id).state, "running");
  assert.ok(readGuide(guide.id).draft, "readable as it is while it's checked");

  const end = await ended(info.jobId!);
  assert.deepEqual(end.type === "done" && end.result, { guideId: guide.id, rechecked: true });

  const { recheck, ...rest } = readGuide(guide.id);
  assert.deepEqual(rest, { ...guide, markdown: "# Vectors\n\nA vector has three components. (pass 1) (pass 2) (pass 3)\n" }, "done and archived, with its first review and figures");
  assert.deepEqual(recheck?.review, {
    passes: [1, 2, 3].map((n) => ({ fixes: [`fix ${n}`], edits: 1, checked: { corrections: [] } })),
    capped: true,
  });
  // A source gone from the library is left out of the check, and said, by name, to the AI and to the student.
  assert.equal(recheck?.unread?.length, 1);
  assert.ok(recheck.unread[0].includes(GONE.name));
  assert.ok(told.every((m) => m.includes(GONE.name) && m.includes("Lecture 01 - Vectors.pdf")));

  // With none of its sources left, it isn't checked, and says why.
  writeGuide({ ...guide, id: "2026-12-02-def456", docs: [GONE] });
  assert.throws(() => recheckGuide("2026-12-02-def456"), (err: Error) => err.message.includes(GONE.name));
  assert.equal(readGuide("2026-12-02-def456").state, "done");
});
