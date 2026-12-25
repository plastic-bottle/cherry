// Course websites: reading calendar feeds, finding a site's feed, the rules for its events, the AI's
// answers for pages without one, and websites' deadlines on the to-do list.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "course-desk-web-"));
process.env.COURSE_DESK_DATA_DIR = dataDir;

const { parseIcs, zonedTime } = await import("../shared/ics.ts");
const { feedItems, webTodoItems, webItemId } = await import("../shared/webItems.ts");
const { buildTodo } = await import("../shared/todoRules.ts");
const { discover, addWebsite, removeWebsite, updateWebsites, listWebsites } = await import("../server/web/websites.ts");
const { checkDeadlines, toWebItems } = await import("../server/ai/webPages.ts");
const { todoData, setOverride } = await import("../server/todo.ts");

const DAY = 86400_000;
const utc = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

// ---------------------------------------------------------------------------- a stand-in course site

let feedEvents: string[] = [];
const ics = () => ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:1.234 Deadlines", ...feedEvents, "END:VCALENDAR"].join("\r\n");
const event = (uid: string, summary: string, at: number, description = "") =>
  ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${summary}`, `DTSTART:${utc(at)}`, description ? `DESCRIPTION:${description}` : "", "END:VEVENT"].filter(Boolean).join("\r\n");

let server: http.Server;
let base = "";
before(async () => {
  server = http.createServer((req, res) => {
    const u = req.url ?? "/";
    const html = (body: string) => {
      res.setHeader("content-type", "text/html");
      res.end(`<html><head><title>1.234 Fall 2026</title></head><body>${body}</body></html>`);
    };
    // Like py.example.edu: the front page links to Calendar, which names its feed only in its text.
    if (u === "/fall26") return html(`<nav><a href="/fall26/calendar">Calendar</a> <a href="/fall26/labs">Labs</a> <a href="/fall26?loginaction=login">Log In</a></nav><p>Welcome</p>`);
    if (u === "/fall26/calendar") return html(`<p>Add these to your calendar using this URL: ${base}/fall26/calendar?ics=1 (don't download it).</p>`);
    if (u === "/fall26/calendar?ics=1") {
      res.setHeader("content-type", "text/calendar");
      return res.end(ics());
    }
    // A site without a feed: a schedule page the AI would read.
    if (u === "/plain") return html(`<a href="/plain/schedule">Schedule</a><a href="/plain/staff">Staff</a><p>Course home</p>`);
    if (u === "/plain/schedule") return html(`<table><tr><td>PS 1</td><td>due Fri Nov 13, 11:59pm</td></tr></table>`);
    if (u === "/private") {
      res.statusCode = 403;
      return res.end("no");
    }
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------- the feed format

test("reading a calendar feed: folded lines, escapes, time zones, all-day events, cancelled ones", () => {
  const cal = parseIcs(
    [
      "BEGIN:VCALENDAR",
      "X-WR-CALNAME:1.234 Deadlines",
      "BEGIN:VTIMEZONE",
      "TZID:America/New_York",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:a@x",
      "SUMMARY:1.234 W0 Reading Due",
      "DESCRIPTION:1.234 Week 0 Reading Due\\n",
      "  Environment Model\\n",
      "  https://py.example.edu/fall26/readings/environment_model",
      "DTSTART;TZID=America/New_York:20260911T220000",
      "BEGIN:VALARM",
      "SUMMARY:not this",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:b@x",
      "SUMMARY:Final Exam\\, Room 34-101",
      "DTSTART;TZID=America/New_York;VALUE=DATE:20261215",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:c@x",
      "SUMMARY:Winter deadline",
      'DTSTART;TZID="Eastern Standard Time":20270115T170000',
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:d@x",
      "SUMMARY:Cancelled quiz",
      "STATUS:CANCELLED",
      "DTSTART:20261101T120000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  assert.equal(cal.name, "1.234 Deadlines");
  assert.deepEqual(
    cal.events.map((e) => e.uid),
    ["a@x", "b@x", "c@x"],
    "the cancelled one is left out",
  );
  const [a, b, c] = cal.events;
  assert.equal(a.summary, "1.234 W0 Reading Due", "the alarm's summary doesn't replace the event's");
  // A folded line loses one space; this feed folds with two, so its lines keep one (as the standard says).
  assert.equal(a.description, "1.234 Week 0 Reading Due\n Environment Model\n https://py.example.edu/fall26/readings/environment_model");
  assert.equal(a.start, Date.UTC(2026, 8, 12, 2, 0), "10pm in New York in September is 2am UTC (daylight time)");
  assert.equal(b.summary, "Final Exam, Room 34-101");
  assert.equal(b.allDay, true);
  assert.equal(b.start, new Date(2026, 11, 15).getTime());
  assert.equal(c.start, Date.UTC(2027, 0, 15, 22, 0), "a Windows zone name, in winter (UTC-5)");
  assert.equal(zonedTime(2026, 3, 8, 12, 0, 0, "America/New_York"), Date.UTC(2026, 2, 8, 16, 0), "just after the switch to daylight time");
});

test("a feed's events: deadlines, exams, and what's left off (releases, late cutoffs, notes)", () => {
  const at = Date.UTC(2026, 10, 20, 22);
  const items = feedItems(
    parseIcs(
      [
        "BEGIN:VCALENDAR",
        event("1", "1.234 W9 Reading Due", at, "1.234 Week 9 Reading Due\\nInheritance\\nhttps://x/readings/inheritance"),
        event("2", "1.234 W9 Assignment Out", at),
        event("3", "1.234 W9 Assignment Due", at, "1.234 Week 9 Assignment Due\\nSymbolic Algebra"),
        event("4", "1.234 W9 Assignment Cutoff", at),
        event("5", "1.234 W9 Assignment Checkoff Due", at, "1.234 Week 9 Assignment Checkoff Due\\nSymbolic Algebra"),
        event("6", "1.234 Final Exam", at),
        event("7", "1.234 note: No recitation", at),
        "END:VCALENDAR",
      ].join("\r\n"),
    ),
    "1.234",
  );
  const view = items.map((i) => [i.title, i.kind, i.hidden]);
  assert.deepEqual(view, [
    ["W9 Reading: Inheritance", "assignment", null],
    ["W9 Assignment Out", "event", "Says when something is released, not when it's due"],
    ["W9 Assignment: Symbolic Algebra", "assignment", null],
    ["W9 Assignment Cutoff", "assignment", "The late cutoff, after the deadline"],
    ["W9 Assignment Checkoff: Symbolic Algebra", "assignment", null],
    ["Final Exam", "exam", null],
    ["note: No recitation", "event", "Looks like a lecture, section or office hours"],
  ]);
});

// ---------------------------------------------------------------------------- finding a site's feed

test("a site's feed is found through its Calendar page, even when only its text names it", async () => {
  const found = await discover(`${base}/fall26`);
  assert.equal(found.kind, "feed");
  if (found.kind === "feed") assert.equal(found.feedUrl, `${base}/fall26/calendar?ics=1`);
});

test("a site without a feed: its page and its schedule pages, for the AI", async () => {
  const found = await discover(`${base}/plain`);
  assert.equal(found.kind, "page");
  if (found.kind !== "page") return;
  assert.deepEqual(
    found.pages.map((p) => p.url),
    [`${base}/plain`, `${base}/plain/schedule`],
    "the staff page isn't a schedule",
  );
  assert.match(found.pages[1].text, /PS 1 \| due Fri Nov 13, 11:59pm/);
  await assert.rejects(discover(`${base}/private`), /answered 403: the page may need you to log in/);
});

// ---------------------------------------------------------------------------- the AI's answers

test("the AI's deadlines must quote the page; one it read before keeps its id", () => {
  const pages = [{ url: `${base}/plain/schedule`, title: "Schedule", text: "PS 1 | due Fri  Nov 13, 11:59pm\nPS 2 | due Fri Nov 20" }];
  const ok = { title: "PS 1", kind: "deadline" as const, date: "2026-11-13", time: "23:59", quote: "PS 1 | due Fri Nov 13, 11:59pm", page: 1 };
  assert.deepEqual(checkDeadlines([ok], pages), [], "spacing may differ");
  assert.match(checkDeadlines([{ ...ok, quote: "PS 1 due Nov 13" }], pages)[0], /isn't on page 1 word for word/);
  assert.match(checkDeadlines([{ ...ok, date: "Nov 13" }], pages)[0], /YYYY-MM-DD/);
  assert.match(checkDeadlines([{ ...ok, time: "11:59pm" }], pages)[0], /HH:MM/);
  assert.match(checkDeadlines([{ ...ok, page: 2 }], pages)[0], /no page 2/);

  const first = toWebItems([ok, { ...ok, title: "PS 2", date: "2026-11-20", time: null, quote: "PS 2 | due Fri Nov 20" }], pages, []);
  assert.equal(first[0].due, new Date(2026, 10, 13, 23, 59).getTime());
  assert.equal(first[1].allDay, true);
  const again = toWebItems([{ ...ok, title: "Problem Set 1" }], pages, first);
  assert.equal(again[0].uid, first[0].uid, "same day, similar title: the same deadline");
});

// ---------------------------------------------------------------------------- on the to-do list

test("adding a website: its deadlines join the to-do list, past ones hidden; it's read again on sync", async () => {
  const now = Date.now();
  feedEvents = [
    event("past", "1.234 W1 Reading Due", now - 3 * DAY, "1.234 Week 1 Reading Due\\nFunctions"),
    event("soon", "1.234 W9 Assignment Due", now + 3 * DAY, "1.234 Week 9 Assignment Due\\nSymbolic Algebra"),
    event("out", "1.234 W9 Assignment Out", now - DAY),
  ];
  const info = await addWebsite({ url: `${base}/fall26`, courseId: null, courseName: "1.234" });
  assert.equal(info.state.kind, "feed");
  assert.equal(info.deadlines, 1);
  const id = info.source.id;
  const web = () => todoData().items.filter((i) => i.source === "web");
  const soon = web().find((i) => i.title === "W9 Assignment: Symbolic Algebra")!;
  assert.equal(soon.courseLabel, "1.234");
  assert.equal(soon.courseId, null);
  assert.equal(soon.hidden, null);
  assert.deepEqual(soon.web, { site: "127.0.0.1", by: "feed" });
  assert.equal(web().find((i) => i.title === "W1 Reading: Functions")!.hidden?.reason, "Already past when you added this website");

  // Ticks and edits stay with an item when the feed is read again.
  setOverride(soon.id, { done: true });
  feedEvents.push(event("next", "1.234 W10 Reading Due", now + 6 * DAY, "1.234 Week 10 Reading Due\\nFunctional Programming"));
  await updateWebsites();
  assert.equal(web().find((i) => i.id === soon.id)!.done?.by, "user");
  assert.ok(web().some((i) => i.title === "W10 Reading: Functional Programming"));
  assert.equal(listWebsites()[0].deadlines, 2);
  assert.equal(soon.id, webItemId(id, "soon"));

  await assert.rejects(addWebsite({ url: `${base}/fall26`, courseName: "1.234" }), /already on the list/);
  await assert.rejects(addWebsite({ url: "not a site", courseName: "x" }), /isn't a web address/);
  await assert.rejects(addWebsite({ url: `${base}/plain` }), /Choose its course/);

  removeWebsite(id);
  assert.equal(web().length, 0);
});

test("a website item's ticks, edits and hiding work like any item's", () => {
  const source = { id: "s1", url: "https://py.example.edu/fall26", courseId: null, courseName: "1.234", addedAt: 0 };
  const state = { kind: "feed" as const, feedUrl: null, pages: [], title: null, checkedAt: 0, error: null, pageHash: null, readHash: null, items: [{ uid: "u", title: "Lab", kind: "assignment" as const, due: 1000, allDay: false, url: null, hidden: null }] };
  const web = webTodoItems(source, state);
  const items = buildTodo({ snapshots: [], overrides: { [web[0].id]: { done: true, edit: { kind: "quiz" } } }, custom: [], proposals: [], web });
  assert.equal(items[0].done?.by, "user");
  assert.equal(items[0].kind, "quiz");
  assert.deepEqual(items[0].edited, { kind: "assignment" });
});
