// Instructions for the AI, by course: the outline of the course it reads, checking its changes (quotes must
// be in the outline word for word), keeping an item's id across runs, and what the changes do to the to-do
// list (items added, rule decisions changed, the user's own changes still winning).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-instructions-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { courseMaterial, checkChanges, toTasks, pendingCourses, instructedHash, materialText } = await import("../server/ai/instructions.ts");
const { buildTodo } = await import("../shared/todoRules.ts");
const { instructedItemId } = await import("../shared/instructed.ts");
const { writeSnapshot } = await import("../server/store.ts");
const { updateSettings } = await import("../server/settings.ts");
const { todoData, setOverride } = await import("../server/todo.ts");
const { writeJson } = await import("../core/server/jsonStore.ts");
const { INSTRUCTED_FILE } = await import("../server/paths.ts");
type Snapshot = import("../shared/canvas.ts").CourseSnapshot;
type State = import("../shared/types.ts").InstructedState;

const DAY = 86400_000;
const future = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const file = (id: number, name: string) => ({ id, name, contentType: "application/pdf", size: 1000, createdAt: Date.now() - 30 * DAY, updatedAt: null, locked: false, folder: null, places: ["Module: Unit 3: Privacy"], path: `12.C34/${name}`, canvasUrl: `https://canvas.test/files/${id}` });

const snapshot = (): Snapshot =>
  ({
    course: { id: 42, name: "12.C34 Ethics of Computing", course_code: "12.C34" },
    syncedAt: Date.now(),
    assignments: [
      { id: 1, name: "Quiz 3", due_at: future(5), points_possible: 3, submission_types: ["online_quiz"], is_quiz_assignment: true, html_url: "https://canvas.test/a/1" },
      { id: 2, name: "Week 6 reading", due_at: future(6), points_possible: null, submission_types: ["not_graded"], html_url: "https://canvas.test/a/2" },
    ],
    groups: [],
    modules: [
      {
        id: 7,
        name: "Unit 3: Privacy",
        items: [
          { id: 70, title: "Lecture Slides Oct 7.pptx", type: "File", content_id: 101 },
          { id: 71, title: "Rachels why privacy is important (Oct 7).pdf", type: "File", content_id: 102 },
          { id: 72, title: "Your Apps Know Where You Were Last Night (Oct 13)", type: "ExternalUrl" },
        ],
      },
    ],
    events: [],
    announcements: [{ id: 5, title: "Quiz moved", message: "<p>Quiz 4 is now on <b>Oct 20</b>.</p>", posted_at: "2026-10-01T12:00:00Z" }],
    pages: [],
    files: { 101: file(101, "Lecture Slides Oct 7.pptx"), 102: file(102, "Rachels why privacy is important (Oct 7).pdf") },
    filesTab: false,
  }) as unknown as Snapshot;

test("the outline has the course's material word for word, with file ids", () => {
  const { sections, docs } = courseMaterial(snapshot());
  const text = materialText(sections);
  assert.match(text, /### Module: Unit 3: Privacy/);
  assert.match(text, /- Rachels why privacy is important \(Oct 7\)\.pdf {2}\(file, f102/);
  assert.match(text, /- Your Apps Know Where You Were Last Night \(Oct 13\) {2}\(link\)/);
  assert.match(text, /### Assignments\n- Quiz 3 {2}\(due /);
  assert.match(text, /### Announcement: Quiz moved .*\nQuiz 4 is now on Oct 20\./);
  assert.deepEqual(docs.map((d) => d.id).sort(), ["f101", "f102"]);
});

test("the AI's changes are checked: quotes from the outline, real dates, files and items", () => {
  const { sections } = courseMaterial(snapshot());
  const docs = new Set(["f101", "f102"]);
  const listed = new Set(["a1"]);
  const hidden = new Set(["a2"]);
  const reading = { title: "Reading: Rachels", kind: "deadline" as const, date: "2026-10-07", time: null, quote: "Rachels why privacy is important (Oct 7).pdf", file: "f102" };
  assert.deepEqual(checkChanges({ add: [reading], hide: [{ item: "a1", reason: "attendance only" }], show: [{ item: "a2", reason: "a real deadline" }] }, sections, docs, listed, hidden), []);
  // Quotes are matched loosely on case, spaces and curly quotes, but not on words.
  assert.deepEqual(checkChanges({ add: [{ ...reading, quote: "rachels  why privacy is important (oct 7)" }], hide: [], show: [] }, sections, docs, listed, hidden), []);
  const bad = checkChanges(
    {
      add: [
        { ...reading, quote: "Rachels reading due Oct 7" },
        { ...reading, date: "Oct 7" },
        { ...reading, time: "7pm" },
        { ...reading, file: "f999" },
      ],
      hide: [{ item: "a2", reason: "x" }],
      show: [{ item: "a1", reason: "x" }],
    },
    sections,
    docs,
    listed,
    hidden,
  );
  assert.equal(bad.length, 6);
  assert.match(bad[0], /isn't in the course outline/);
  assert.match(bad[1], /YYYY-MM-DD/);
  assert.match(bad[2], /HH:MM/);
  assert.match(bad[3], /no file f999/);
  assert.match(bad[4], /Hiding a2/);
  assert.match(bad[5], /Showing a1/);
});

test("an item the AI lists again keeps its id and when it was first added", () => {
  const { sections, docs } = courseMaterial(snapshot());
  const add = [{ title: "Reading: Rachels, Why Privacy Is Important", kind: "deadline" as const, date: "2026-10-07", time: null, quote: "Rachels why privacy is important (Oct 7).pdf", file: "f102" }];
  const first = toTasks(add, sections, docs, [], 1000);
  assert.equal(first[0].where, "Module: Unit 3: Privacy");
  assert.equal(first[0].docId, "f102");
  assert.equal(first[0].url, "https://canvas.test/files/102");
  assert.equal(first[0].allDay, true);
  const again = toTasks([{ ...add[0], title: "Rachels: Why Privacy Is Important" }], sections, docs, first, 5000);
  assert.equal(again[0].uid, first[0].uid);
  assert.equal(again[0].addedAt, 1000);
  const moved = toTasks([{ ...add[0], date: "2026-10-08" }], sections, docs, first, 5000);
  assert.notEqual(moved[0].uid, first[0].uid, "a different day is a different item");
});

test("on the to-do list: items added, rule decisions changed, the user's changes still win", () => {
  const s = snapshot();
  const now = Date.now();
  const state: State = {
    hash: "x",
    ranAt: now,
    error: null,
    tasks: [
      { uid: "soon", title: "Reading: Rachels", kind: "assignment", due: now + 2 * DAY, allDay: true, quote: "Rachels why privacy is important (Oct 7).pdf", where: "Module: Unit 3: Privacy", docId: "f102", url: null, addedAt: now },
      { uid: "past", title: "Reading: Shafer-Landau", kind: "assignment", due: now - 10 * DAY, allDay: true, quote: "x", where: "Module: Unit 1", addedAt: now },
    ],
    hide: { a1: "attendance only" },
    show: { a2: "a real deadline" },
  };
  const items = buildTodo({ snapshots: [s], overrides: {}, custom: [], proposals: [], instructed: { 42: state } });
  const soon = items.find((i) => i.id === instructedItemId(42, "soon"))!;
  assert.equal(soon.source, "instructions");
  assert.equal(soon.hidden, null);
  assert.deepEqual(soon.found, { where: "Module: Unit 3: Privacy", quote: "Rachels why privacy is important (Oct 7).pdf" });
  assert.equal(soon.files?.[0].docId, "f102");
  assert.match(items.find((i) => i.id === instructedItemId(42, "past"))!.hidden?.reason ?? "", /Already past/);
  assert.match(items.find((i) => i.id === "a1")!.hidden?.reason ?? "", /Your instructions for the course: attendance only/);
  const shown = items.find((i) => i.id === "a2")!;
  assert.equal(shown.hidden, null);
  assert.equal(shown.shownBecause, "a real deadline");
  // The user's own changes win over the instructions'.
  const mine = buildTodo({ snapshots: [s], overrides: { a1: { hidden: false }, [instructedItemId(42, "soon")]: { done: true } }, custom: [], proposals: [], instructed: { 42: state } });
  assert.equal(mine.find((i) => i.id === "a1")!.hidden, null);
  assert.equal(mine.find((i) => i.id === instructedItemId(42, "soon"))!.done?.by, "user");
});

test("a course is followed again only when its instructions or material change; others are left alone", () => {
  const s = snapshot();
  writeSnapshot(s);
  updateSettings({ courseIds: [42], courseInstructions: {} });
  assert.equal(pendingCourses().length, 0, "no instructions: nothing to do");
  updateSettings({ courseInstructions: { "42": "  Also make a task for each reading with a date in its title.  " } });
  const pending = pendingCourses();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].instructions, "Also make a task for each reading with a date in its title.");
  // Followed: nothing more to do until something changes.
  writeJson(INSTRUCTED_FILE, { 42: { hash: pending[0].hash, ranAt: Date.now(), error: null, tasks: [], hide: {}, show: {} } });
  assert.equal(pendingCourses().length, 0);
  assert.equal(pendingCourses(true).length, 1, "Follow them now does it anyway");
  updateSettings({ courseInstructions: { "42": "Also make tasks for the optional readings." } });
  assert.equal(pendingCourses().length, 1, "changed instructions");
  const changed = snapshot();
  changed.modules[0].items!.push({ id: 73, title: "A new reading (Oct 20).pdf", type: "File" });
  assert.notEqual(instructedHash("same", courseMaterial(changed).sections), instructedHash("same", courseMaterial(s).sections), "new material");
});

test("the to-do list shows the AI's items only for courses with instructions, and they take ticks", () => {
  writeSnapshot(snapshot());
  const task = { uid: "t1", title: "Reading: Rachels", kind: "assignment", due: Date.now() + DAY, allDay: true, quote: "q", where: "w", addedAt: Date.now() };
  writeJson(INSTRUCTED_FILE, { 42: { hash: "x", ranAt: Date.now(), error: null, tasks: [task], hide: {}, show: {} } });
  updateSettings({ courseIds: [42], courseInstructions: { "42": "Readings with dates." } });
  const id = instructedItemId(42, "t1");
  assert.ok(todoData().items.some((i) => i.id === id));
  setOverride(id, { done: true });
  assert.equal(todoData().items.find((i) => i.id === id)!.done?.by, "user");
  // Instructions removed: back to the rules alone.
  updateSettings({ courseInstructions: {} });
  assert.ok(!todoData().items.some((i) => i.id === id));
});
