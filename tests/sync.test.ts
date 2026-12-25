// The whole sync against the fake Canvas: files land in one place per course, nothing unchanged is
// downloaded twice, and the to-do list and library come out right.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Server } from "node:http";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-test-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { startFakeCanvas, FAKE_TOKEN } = await import("../scripts/fake-canvas.ts");
const { Job } = await import("../core/server/jobs.ts");
const { runSync } = await import("../server/canvas/sync.ts");
const { updateSettings, getSettings, syncDir } = await import("../server/settings.ts");
const { todoData } = await import("../server/todo.ts");
const { buildLibrary, docText, findDoc } = await import("../server/library.ts");

let server: Server;

before(async () => {
  server = await startFakeCanvas(0);
  const port = (server.address() as { port: number }).port;
  updateSettings({ canvasUrl: `http://localhost:${port}`, canvasToken: FAKE_TOKEN });
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("a first sync downloads every course's files, once each", async () => {
  const report = await runSync(new Job("sync", "sync", "Sync"), getSettings(), syncDir());
  assert.equal(report.error, undefined);
  assert.deepEqual(
    report.courses.map((c) => c.name),
    ["Linear Algebra", "Design and Analysis of Algorithms"],
    "current courses only",
  );
  const root = syncDir();
  const exists = (p: string) => fs.existsSync(path.join(root, ...p.split("/")));
  // Files tab folders.
  assert.ok(exists("MATH 221/Files/Lectures/Lecture 01 - Vectors.pdf"));
  assert.ok(exists("MATH 221/Files/Problem sets/Problem Set 3.pdf"));
  assert.ok(exists("MATH 221/Files/Syllabus.pdf"));
  // CS 161 hides its Files tab: files come from modules and pages.
  assert.ok(exists("CS 161/Modules/01 Lectures/L1 Asymptotics.pdf"));
  assert.ok(exists("CS 161/Modules/02 Homework/pset2.pdf"), "module items listed separately");
  assert.ok(exists("CS 161/Pages/Homework policy files/diagram.png"));
  assert.ok(exists("MATH 221/Pages/Office hours.html"));
  // CS 161 hides its Pages tab too: its pages come from its home page's links, and theirs.
  assert.ok(exists("CS 161/Pages/CS 161 Home.html"));
  assert.ok(exists("CS 161/Pages/Lecture notes files/Lect1.pdf"), "a file on a page only the home page links to");
  assert.ok(!exists("CS 161/Pages/Office hours.html"), "another course's page isn't this course's");
  // Videos are skipped by default; locked files aren't downloaded.
  assert.ok(!exists("MATH 221/Files/Lectures/Lecture 04 recording.mp4"));
  assert.ok(!exists("MATH 221/Files/Problem sets/Solutions 2.pdf"));
  const math = report.courses[0];
  assert.equal(math.added.length, 5);
  assert.deepEqual(
    math.skipped.map((s) => s.name),
    ["Lecture 04 recording.mp4"],
  );

  // Pages link to the synced copies.
  const page = fs.readFileSync(path.join(root, "MATH 221", "Pages", "Office hours.html"), "utf8");
  assert.match(page, /src="\/api\/docs\/f5001\/content"/);
  // ...of pages too; other links within Canvas get its address, as the copy isn't on Canvas.
  const home = fs.readFileSync(path.join(root, "CS 161", "Pages", "CS 161 Home.html"), "utf8");
  assert.match(home, /href="\/api\/docs\/p102%3Alecture-notes\/content"/);
  assert.match(home, /href="\/api\/docs\/p102%3Ahomework-policy\/content"/);
  assert.match(home, new RegExp(`href="${getSettings().canvasUrl}/courses/101/pages/office-hours"`));
  assert.doesNotMatch(home, /<base href/);
});

test("a second sync downloads nothing new", async () => {
  const report = await runSync(new Job("sync", "sync", "Sync"), getSettings(), syncDir());
  for (const c of report.courses) {
    assert.deepEqual(c.added, [], c.name);
    assert.deepEqual(c.updated, [], c.name);
  }
});

test("the to-do list: real deadlines, Canvas submissions only", () => {
  const { items } = todoData();
  const by = (title: string) => items.find((i) => i.title === title)!;
  assert.equal(by("Problem Set 2").done?.by, "canvas");
  assert.equal(by("Problem Set 3").done, null);
  assert.equal(by("Problem Set 3").files?.[0].docId, "f5004");
  // CS 161 posts pset2.pdf in its Homework module, without linking it from "Homework 2".
  assert.deepEqual(
    by("Homework 2").files?.map((f) => [f.docId, f.by]),
    [["f6003", "match"]],
  );
  assert.ok(by("Lecture 3 notes").hidden, "lecture notes are filtered");
  assert.equal(by("Midterm 1").kind, "exam");
  assert.equal(by("Midterm 1").hidden, null);
  // The Midterm 1 calendar event is the same exam as the assignment.
  const event = items.find((i) => i.id === "e703")!;
  assert.match(event.hidden?.reason ?? "", /same exam/);
  // Gradescope: graded, but Canvas has no submission, so it's not done.
  const hw1 = by("Homework 1");
  assert.equal(hw1.method, "external");
  assert.equal(hw1.tool, "Gradescope");
  assert.equal(hw1.done, null);
  assert.equal(hw1.canvas?.graded, true);
  // Paper problem set with a grade isn't marked done either.
  assert.equal(by("Problem Set 1").done, null);
  assert.equal(by("Final exam").kind, "exam");
  assert.ok(by("Section").hidden);
  assert.ok(by("Midterm review session").hidden);
  assert.equal(by("Project proposal").done?.by, "canvas");
});

test("the library: modules, files and pages, and text of slides", () => {
  const lib = buildLibrary();
  assert.equal(lib.courses.length, 2);
  const math = lib.courses.find((c) => c.code === "MATH 221")!;
  assert.equal(math.modules.length, 3);
  assert.equal(math.modules[1].items[1].docId, "f5002");
  assert.ok(math.links.some((l) => l.url.includes("youtube")));
  const slides = docText("f5003");
  assert.match(slides, /Slide 1\nEigenvalues\nAv = λv/);
  assert.match(docText("p101:office-hours"), /Tuesdays 3–5 PM/);
  assert.equal(findDoc("f5007").doc.skipped, "Locked on Canvas");
});

test("the AI looks only at open items without files, and again only when something changed", async () => {
  const { pendingLinks, wantsFiles } = await import("../server/ai/links.ts");
  const { readAiLinks, writeAiLinks } = await import("../server/store.ts");
  const { setOverride } = await import("../server/todo.ts");
  const { BadRequestError } = await import("../core/server/http.ts");
  const { pending } = pendingLinks();
  const titles = pending.map((p) => p.item.title).sort();
  // Problem Set 3 has its file (from the description) and Homework 2 its file (found by name);
  // done, hidden and past items are left alone.
  assert.ok(titles.includes("Project checkpoint"), titles.join(", "));
  assert.ok(titles.includes("Final exam"), "exams get review material");
  assert.ok(!titles.includes("Homework 2") && !titles.includes("Problem Set 3") && !titles.includes("Problem Set 2") && !titles.includes("Lecture 3 notes"), titles.join(", "));
  assert.ok(pending.every((p) => wantsFiles(p.item, Date.now())));

  // What the AI saves is shown on the item, as found by the AI.
  const state = readAiLinks();
  for (const p of pending) state.considered[p.item.id] = p.sig;
  const checkpoint = pending.find((p) => p.item.title === "Project checkpoint")!.item.id;
  state.links[checkpoint] = [{ docId: "f6005", role: "file", why: "Its instructions" }];
  writeAiLinks(state);
  const item = todoData().items.find((i) => i.id === checkpoint)!;
  assert.deepEqual(item.files?.map((f) => [f.docId, f.by]), [["f6005", "ai"]]);
  assert.equal(pendingLinks().pending.length, 0, "nothing new to look at");

  // Removing the AI's file puts the item back on the list, with the removal noted.
  assert.throws(() => setOverride(checkpoint, { unlink: "../f6005" }), BadRequestError);
  setOverride(checkpoint, { unlink: "f6005" });
  assert.deepEqual(todoData().items.find((i) => i.id === checkpoint)!.files, []);
  assert.deepEqual(pendingLinks().pending.map((p) => p.item.id), [checkpoint]);
});

test("changing an item's label, title and date, and undoing it", async () => {
  const { setOverride, validEdit } = await import("../server/todo.ts");
  const item = () => todoData().items.find((i) => i.id === "a2")!; // Problem Set 3
  const due = item().due;
  setOverride("a2", { edit: validEdit({ kind: "quiz", title: "Problem Set 3 (quiz)" }) });
  assert.equal(item().kind, "quiz");
  assert.equal(item().title, "Problem Set 3 (quiz)");
  assert.deepEqual(item().edited, { kind: "assignment", title: "Problem Set 3" }, "what it was before");
  assert.equal(item().due, due, "the date wasn't changed");
  // A new edit replaces the old one; the done state and links are untouched.
  const newDue = due! + 86400_000;
  setOverride("a2", { edit: validEdit({ due: newDue }) });
  assert.equal(item().kind, "assignment");
  assert.equal(item().due, newDue);
  assert.deepEqual(item().edited, { due });
  assert.equal(item().files?.[0].docId, "f5004");
  setOverride("a2", { edit: null });
  assert.equal(item().edited, undefined);
  assert.equal(item().due, due);
  // An event can become a quiz (or anything), and back.
  setOverride("e801", { edit: validEdit({ kind: "quiz", title: "Section quiz" }) });
  assert.equal(todoData().items.find((i) => i.id === "e801")!.kind, "quiz");
  setOverride("e801", { edit: null });
  assert.throws(() => validEdit({ kind: "party" }), /Unknown label/);
  assert.throws(() => validEdit({ title: "  " }), /title/);
  assert.equal(validEdit({}), null, "nothing changed is no change");
});
