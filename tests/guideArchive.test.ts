// Archiving a study guide: only a done one, kept whole on disk, and brought back as it was.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Guide } from "../shared/types.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-archive-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { archiveGuide } = await import("../server/ai/guide.ts");
const { listGuides, readGuide, writeGuide } = await import("../server/store.ts");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const STATES = ["done", "running", "paused", "failed", "cancelled"] as const;
const guide = (state: Guide["state"]): Guide => ({
  id: state,
  title: `A ${state} guide`,
  createdAt: STATES.indexOf(state),
  courseIds: [1],
  docs: [{ id: "d1", name: "Lect1.pdf" }],
  state,
  model: "claude",
  instructions: "Worked examples.",
  markdown: `# A ${state} guide\n\n$x^2$`,
});

test("only a done guide is archived; it's kept whole, listed as archived, and brought back", () => {
  for (const s of STATES) writeGuide(guide(s));

  archiveGuide("done", true);
  for (const s of STATES.filter((s) => s !== "done")) assert.throws(() => archiveGuide(s, true), `a ${s} guide isn't archived`);

  // Read back from disk, as after a restart.
  const archived = (list: ReturnType<typeof listGuides>) => list.filter((g) => g.archived).map((g) => g.id);
  assert.deepEqual(archived(listGuides()), ["done"]);
  assert.deepEqual(readGuide("done"), { ...guide("done"), archived: true }, "nothing else changed");

  archiveGuide("done", false);
  assert.deepEqual(archived(listGuides()), []);
  assert.deepEqual(readGuide("done"), guide("done"), "as it was before archiving");
});
