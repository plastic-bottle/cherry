import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip, writeZip } from "../core/server/unzip.ts";
import { nextLink } from "../server/canvas/client.ts";
import { numbered, safeName, safePath } from "../server/canvas/names.ts";
import { htmlToText, linkedFileIds, linkedPageUrls, textLinks, textWithoutLinks, webLinks } from "../shared/html.ts";
import { closeTab, initialLayout, moveTab, openTab } from "../client/src/lib/layout.ts";
import { dueLabel, groupOf } from "../client/src/lib/todoGroups.ts";
import { assignedDates, periodDate } from "../client/src/lib/guidePeriod.ts";
import type { TodoItem } from "../shared/types.ts";

test("file links in Canvas HTML", () => {
  const html = '<a href="/courses/1/files/42/download?wrap=1">PS</a> <img src="https://x.edu/courses/1/files/43/preview"> <a href="/files/44">x</a> /files/45abc';
  assert.deepEqual(linkedFileIds(html), [42, 43, 44]);
  assert.deepEqual(linkedFileIds(null), []);
  // As 18.100B's home page links its pages, and as Canvas tags them; another course's pages aren't this one's.
  const home =
    '<a href="https://canvas.example.edu/courses/12345/pages/lecture-schedule-and-notes">Notes</a> <a href="/courses/12345/pages/homework?module_item_id=3" data-api-endpoint="https://canvas.example.edu/api/v1/courses/12345/pages/homework">HW</a> <a href="/courses/12345/pages/caf%C3%A9-hours#top">Café</a> <a href="/courses/33011/pages/old">Old</a>';
  assert.deepEqual(linkedPageUrls(home, 12345), ["lecture-schedule-and-notes", "homework", "café-hours"]);
});

test("HTML to text keeps paragraphs and lists", () => {
  assert.equal(htmlToText("<p>Midterm&nbsp;1 is <b>Oct&nbsp;16</b>.</p><ul><li>Room 120</li><li>Bring ID</li></ul>"), "Midterm 1 is Oct 16.\n\n• Room 120\n• Bring ID");
  assert.equal(htmlToText("<script>alert(1)</script>Hi &amp; bye &#8211; ok"), "Hi & bye – ok");
});

test("links to other websites in Canvas HTML", () => {
  const online = "https://lms.example.edu/learn/course/course-v1:SchoolX+1.001r_24+2026_Fall/block-v1:SchoolX+1.001r_24+2026_Fall+type@sequential+block@7263";
  // As Canvas sends an online problem set's description, with the scripts it adds.
  const pset = `<p><a class="inline_disabled" title="Link" href="${online}" target="_blank">Online Problem Set #7 (out of 28 points)</a></p><script src="https://instructure-uploads.s3.amazonaws.com/x/login-page-changes.js"></script>`;
  const cases: Array<[string, string | null, Array<{ url: string; label: string }>]> = [
    ["an online problem set", pset, [{ url: online, label: "Online Problem Set #7 (out of 28 points)" }]],
    [
      "Canvas's own links, mail and anchors left out",
      '<a href="/courses/1/files/42">PS</a> <a href="https://canvas.example.edu/courses/1/pages/x">Page</a> <a href="mailto:ta@example.edu">TA</a> <a href="#q2">Q2</a> <a>none</a>',
      [],
    ],
    [
      "each once; entities decoded; bare addresses named by their site",
      `<a href='https://x.org/a?b=1&amp;c=2'><b>Part&nbsp;A</b></a> <A HREF=https://x.org/a?b=1&c=2>again</A> <a href="https://y.org/doc">https://y.org/doc</a> <a href="https://z.org/"> </a>`,
      [
        { url: "https://x.org/a?b=1&c=2", label: "Part A" },
        { url: "https://y.org/doc", label: "y.org" },
        { url: "https://z.org/", label: "z.org" },
      ],
    ],
    ["no description", null, []],
  ];
  for (const [name, html, want] of cases) assert.deepEqual(webLinks(html, "canvas.example.edu"), want, name);
});

test("links written out in a feed's text, and the text shown beside them", () => {
  // As 1.234's calendar feed describes an assignment.
  const lab = "1.234 Week 0 Assignment Due\nImage Processing\nhttps://py.example.edu/fall26/labs/image_processing";
  const labLinks = [{ url: "https://py.example.edu/fall26/labs/image_processing", label: "Image Processing" }];
  assert.deepEqual(textLinks(lab), labLinks);
  assert.equal(textWithoutLinks(lab, labLinks), "1.234 Week 0 Assignment Due");

  // In a sentence: named by where it goes, without the punctuation after it, each page once.
  const prose = "Submit at https://py.example.edu/fall26/labs/lisp/. Questions (https://piazza.com/x) or https://py.example.edu/fall26/labs/lisp";
  const proseLinks = textLinks(prose);
  assert.deepEqual(proseLinks, [
    { url: "https://py.example.edu/fall26/labs/lisp/", label: "py.example.edu/fall26/labs/lisp" },
    { url: "https://piazza.com/x", label: "piazza.com/x" },
  ]);
  assert.equal(textWithoutLinks(prose, proseLinks), prose, "a sentence stays as it is");

  // A description that's only its link's words (an online problem set on Canvas) isn't shown again.
  assert.equal(textWithoutLinks("Online Problem Set #7 (out of 28 points)", [{ url: "https://lms.example.edu/x", label: "Online Problem Set #7 (out of 28 points)" }]), null);
  assert.deepEqual(textLinks(undefined), []);
});

test("safe file names", () => {
  assert.equal(safeName('Week 3: "Eigen/values"?'), "Week 3_ _Eigen_values__");
  assert.equal(safeName("CON"), "_CON");
  assert.equal(safeName("notes. "), "notes");
  assert.equal(safeName(""), "Untitled");
  assert.equal(safeName(`${"x".repeat(100)}.pdf`, 20).length, 20);
  assert.ok(safeName(`${"x".repeat(100)}.pdf`, 20).endsWith(".pdf"));
  assert.equal(safePath("Files", "Lectures/Week 1", "a:b.pdf"), "Files/Lectures/Week 1/a_b.pdf");
  assert.equal(numbered("notes.pdf", 7), "notes (7).pdf");
});

test("Link header pagination", () => {
  assert.equal(nextLink('<https://c.edu/api/v1/x?page=2>; rel="next", <https://c.edu/api/v1/x?page=1>; rel="first"'), "https://c.edu/api/v1/x?page=2");
  assert.equal(nextLink('<https://c.edu/api/v1/x?page=1>; rel="first"'), null);
  assert.equal(nextLink(null), null);
});

test("ZIP round trip", () => {
  const zip = writeZip([
    { name: "a.txt", data: "hello" },
    { name: "dir/b.xml", data: "<x/>" },
  ]);
  const out = readZip(zip, (n) => n.endsWith(".xml"));
  assert.deepEqual([...out.keys()], ["dir/b.xml"]);
  assert.equal(out.get("dir/b.xml")!.toString(), "<x/>");
});

test("panes: open, open to the side, move, close", () => {
  let l = initialLayout();
  l = openTab(l, "doc:f1");
  assert.deepEqual(l.panes[0].tabs, ["todo", "doc:f1"]);
  l = openTab(l, "doc:f2", true);
  assert.equal(l.panes.length, 2);
  assert.deepEqual(l.panes[1].tabs, ["doc:f2"]);
  assert.equal(l.focused, l.panes[1].id);
  // Opening a tab that's already open shows it where it is.
  l = openTab(l, "doc:f1");
  assert.equal(l.focused, l.panes[0].id);
  assert.equal(l.panes[0].active, "doc:f1");
  l = moveTab(l, "doc:f1", l.panes[0].id, l.panes[1].id, "doc:f2");
  assert.deepEqual(l.panes[1].tabs, ["doc:f1", "doc:f2"]);
  l = closeTab(l, l.panes[0].id, "todo");
  assert.equal(l.panes.length, 1, "an empty pane closes");
  assert.deepEqual(l.panes[0].tabs, ["doc:f1", "doc:f2"]);
});

test("to-do groups by time", () => {
  const now = new Date(2026, 10, 4, 12, 0).getTime(); // Wednesday
  const item = (due: number | null, extra: Partial<TodoItem> = {}): TodoItem => ({
    id: "a1",
    courseId: 1,
    title: "x",
    kind: "assignment",
    due,
    method: "canvas",
    canvas: null,
    done: null,
    hidden: null,
    source: "assignment",
    ...extra,
  });
  const H = 3600_000;
  assert.equal(groupOf(item(now - 2 * H), now), "overdue");
  assert.equal(groupOf(item(now - 30 * 24 * H), now), "earlier");
  assert.equal(groupOf(item(now + 2 * H), now), "today");
  assert.equal(groupOf(item(now + 24 * H), now), "tomorrow");
  assert.equal(groupOf(item(new Date(2026, 10, 8, 23, 59).getTime()), now), "week", "Sunday is this week");
  assert.equal(groupOf(item(new Date(2026, 10, 10, 9, 0).getTime()), now), "nextweek");
  assert.equal(groupOf(item(new Date(2026, 11, 1).getTime()), now), "later");
  assert.equal(groupOf(item(null), now), "undated");
  assert.equal(groupOf(item(now - 2 * H, { kind: "exam", source: "event" }), now), "past");
  assert.equal(groupOf(item(now + H, { done: { by: "canvas", at: now, detail: "" } }), now), "done");
  assert.equal(groupOf(item(now + H, { hidden: { by: "rule", reason: "" } }), now), "hidden");
  assert.equal(dueLabel(item(now + 24 * H), now).startsWith("Tomorrow"), true);
});

test("a study guide's period takes documents posted in it, and ones the to-do list has for a day in it", () => {
  const day = (m: number, d: number) => new Date(2026, m - 1, d).getTime();
  const link = (docId: string) => ({ docId, role: "file" as const, by: "ai" as const, why: "" });
  const item = (due: number | null, docIds: string[]): TodoItem => ({
    id: "i1",
    courseId: 1,
    title: "Reading",
    kind: "assignment",
    due,
    method: "none",
    canvas: null,
    done: null,
    hidden: null,
    source: "instructions",
    files: docIds.map(link),
  });
  const assigned = assignedDates([item(day(11, 30), ["smith", "roadmap"]), item(day(12, 20), ["smith"]), item(null, ["undated"])]);
  assert.deepEqual(assigned.get("smith"), [day(11, 30), day(12, 20)]);
  assert.equal(assigned.has("undated"), false);

  const [a, b] = [day(11, 15), day(12, 6) + 86399_999];
  // Posted at the start of term for a class on Nov 30 (a course's reading, which was left out): in, for Nov 30.
  assert.deepEqual(periodDate({ createdAt: day(8, 31), updatedAt: day(8, 31) }, assigned.get("smith"), a, b), { at: day(11, 30), assigned: true });
  // Posted in the period: listed by that, whatever it's for.
  assert.deepEqual(periodDate({ createdAt: day(11, 20), updatedAt: null }, [day(11, 30)], a, b), { at: day(11, 20), assigned: false });
  // Neither posted nor assigned in it, or nothing known: out.
  assert.equal(periodDate({ createdAt: day(8, 31), updatedAt: null }, [day(10, 1), day(12, 20)], a, b), null);
  assert.equal(periodDate({ createdAt: null, updatedAt: null }, undefined, a, b), null);
});
