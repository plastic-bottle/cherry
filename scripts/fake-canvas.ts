// A stand-in for a school's Canvas, with two current courses and a past one, for trying the app
// and for the tests. It serves the API endpoints the sync uses, paginated like Canvas, with dates
// relative to today.
//
//   npm run fake-canvas        (http://localhost:3299; access token: test-token)
//
// Then in Cherry's Settings, use http://localhost:3299 as the Canvas address.
import type { Server } from "node:http";
import express, { type Request, type Response } from "express";
import { writeZip } from "../core/server/unzip.ts";

export const FAKE_TOKEN = "test-token";
const DAY = 86400_000;

/** A minimal one-page PDF showing `lines`. */
export function makePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const text = lines.map((l, i) => `BT /F1 ${i === 0 ? 20 : 12} Tf 72 ${720 - i * 26} Td (${esc(l)}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** A minimal .pptx with one text box per slide. */
export function makePptx(slides: string[][]): Buffer {
  const slide = (lines: string[]) =>
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody>${lines
      .map((l) => `<a:p><a:r><a:t>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</a:t></a:r></a:p>`)
      .join("")}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return writeZip([
    { name: "[Content_Types].xml", data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    ...slides.map((s, i) => ({ name: `ppt/slides/slide${i + 1}.xml`, data: slide(s) })),
  ]);
}

interface FakeFile {
  id: number;
  name: string;
  folder: number | null;
  type: string;
  daysAgo: number;
  body: () => Buffer;
  locked?: boolean;
}

/** Builds the fake school. `now` fixes "today" (the tests pass one). */
export function fakeData(now = Date.now()) {
  const at = (days: number, hour = 23, minute = 59) => {
    const d = new Date(now + days * DAY);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const term = { id: 7, name: "Fall 2026", start_at: new Date(now - 60 * DAY).toISOString(), end_at: new Date(now + 60 * DAY).toISOString() };
  const pastTerm = { id: 6, name: "Spring 2026", start_at: new Date(now - 300 * DAY).toISOString(), end_at: new Date(now - 160 * DAY).toISOString() };

  const files: Record<number, FakeFile[]> = {
    101: [
      { id: 5001, name: "Lecture 01 - Vectors.pdf", folder: 11, type: "application/pdf", daysAgo: 40, body: () => makePdf(["Lecture 1: Vectors", "A vector is an element of a vector space.", "Addition and scalar multiplication."]) },
      { id: 5002, name: "Lecture 02 - Linear maps.pdf", folder: 11, type: "application/pdf", daysAgo: 12, body: () => makePdf(["Lecture 2: Linear maps", "T(u + v) = T(u) + T(v) and T(cv) = cT(v).", "Kernel and image; rank-nullity."]) },
      { id: 5003, name: "Lecture 03 - Eigenvalues.pptx", folder: 11, type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", daysAgo: 5, body: () => makePptx([["Eigenvalues", "Av = λv for a nonzero v"], ["The characteristic polynomial", "det(A − λI) = 0"]]) },
      { id: 5004, name: "Problem Set 3.pdf", folder: 12, type: "application/pdf", daysAgo: 6, body: () => makePdf(["Problem Set 3", "1. Find the eigenvalues of [[2,1],[1,2]].", "2. Show that similar matrices have the same trace."]) },
      { id: 5005, name: "Syllabus.pdf", folder: null, type: "application/pdf", daysAgo: 58, body: () => makePdf(["MATH 221 Syllabus", "Midterm 1: in class, two weeks from the start of November.", "Final exam: see the registrar."]) },
      { id: 5006, name: "Lecture 04 recording.mp4", folder: 11, type: "video/mp4", daysAgo: 3, body: () => Buffer.alloc(1024) },
      { id: 5007, name: "Solutions 2.pdf", folder: 12, type: "application/pdf", daysAgo: 2, body: () => makePdf(["Solutions to Problem Set 2"]), locked: true },
    ],
    102: [
      { id: 6001, name: "L1 Asymptotics.pdf", folder: null, type: "application/pdf", daysAgo: 30, body: () => makePdf(["Asymptotic notation", "f = O(g) if f(n) <= c g(n) for large n."]) },
      { id: 6002, name: "L2 Sorting.pdf", folder: null, type: "application/pdf", daysAgo: 9, body: () => makePdf(["Sorting", "Merge sort runs in O(n log n) time."]) },
      { id: 6003, name: "pset2.pdf", folder: null, type: "application/pdf", daysAgo: 8, body: () => makePdf(["CS 161 Problem Set 2", "Prove that merge sort is stable."]) },
      // Only the AI can tell these go with "Project checkpoint" and the final exam (the names don't match).
      { id: 6005, name: "Checkpoint instructions.pdf", folder: null, type: "application/pdf", daysAgo: 3, body: () => makePdf(["Project checkpoint", "Submit a two-page progress report."]) },
      { id: 6006, name: "Final review sheet.pdf", folder: null, type: "application/pdf", daysAgo: 1, body: () => makePdf(["CS 161 Final review", "Topics: sorting, graphs, dynamic programming."]) },
      // Only on the "Lecture notes" page, which only the home page links to.
      { id: 6007, name: "Lect1.pdf", folder: null, type: "application/pdf", daysAgo: 6, body: () => makePdf(["CS 161 Lecture 1 notes", "Asymptotic notation."]) },
      { id: 6004, name: "diagram.png", folder: null, type: "image/png", daysAgo: 8, body: () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") },
    ],
  };
  const folders: Record<number, Array<{ id: number; name: string; full_name: string }>> = {
    101: [
      { id: 10, name: "course files", full_name: "course files" },
      { id: 11, name: "Lectures", full_name: "course files/Lectures" },
      { id: 12, name: "Problem sets", full_name: "course files/Problem sets" },
    ],
  };
  const fileById = new Map<number, FakeFile & { course: number }>();
  for (const [c, list] of Object.entries(files)) for (const f of list) fileById.set(f.id, { ...f, course: Number(c) });

  const courses = [
    { id: 101, name: "Linear Algebra", course_code: "MATH 221", workflow_state: "available", term, concluded: false, syllabus_body: '<p>Welcome to MATH 221.</p><p><strong>Midterm 1</strong> is on ' + new Date(at(9)).toDateString() + ', 7:00–9:00 PM in Room 120.</p><p>See the <a href="/courses/101/files/5005">syllabus PDF</a>.</p>' },
    { id: 102, name: "Design and Analysis of Algorithms", course_code: "CS 161", workflow_state: "available", term, concluded: false, syllabus_body: "<p>Homework is due on Gradescope every Friday.</p>" },
    { id: 90, name: "World History", course_code: "HIST 101", workflow_state: "completed", term: pastTerm, concluded: true, syllabus_body: "" },
  ];

  const assignments: Record<number, unknown[]> = {
    101: [
      { id: 1, name: "Problem Set 2", due_at: at(-4), points_possible: 20, submission_types: ["online_upload"], html_url: "/courses/101/assignments/1", assignment_group_id: 1, submission: { submitted_at: at(-5, 21, 10), workflow_state: "graded", score: 18 } },
      { id: 2, name: "Problem Set 3", due_at: at(2), points_possible: 20, description: '<p>Download <a href="/courses/101/files/5004/download">Problem Set 3</a>. Submit a PDF.</p>', submission_types: ["online_upload"], html_url: "/courses/101/assignments/2", assignment_group_id: 1, submission: { submitted_at: null, workflow_state: "unsubmitted" } },
      { id: 3, name: "Lecture 3 notes", due_at: at(0, 10, 0), points_possible: 0, submission_types: ["none"], html_url: "/courses/101/assignments/3", assignment_group_id: 2, submission: null },
      { id: 4, name: "Midterm 1", due_at: at(9, 19, 0), points_possible: 100, submission_types: ["on_paper"], html_url: "/courses/101/assignments/4", assignment_group_id: 3, submission: { submitted_at: null, workflow_state: "unsubmitted" } },
      { id: 5, name: "Reading quiz 4", due_at: at(1, 9, 0), points_possible: 5, submission_types: ["online_quiz"], is_quiz_assignment: true, html_url: "/courses/101/assignments/5", assignment_group_id: 1, submission: { submitted_at: null, workflow_state: "unsubmitted" } },
      { id: 6, name: "Problem Set 1", due_at: at(-11), points_possible: 20, submission_types: ["on_paper"], html_url: "/courses/101/assignments/6", assignment_group_id: 1, submission: { submitted_at: null, workflow_state: "graded", score: 17 } },
    ],
    102: [
      { id: 21, name: "Homework 2", due_at: at(3, 17, 0), points_possible: 50, submission_types: ["external_tool"], external_tool_tag_attributes: { url: "https://www.gradescope.com/auth/lti/callback" }, html_url: "/courses/102/assignments/21", assignment_group_id: 5, submission: { submitted_at: null, workflow_state: "unsubmitted" } },
      { id: 22, name: "Homework 1", due_at: at(-4, 17, 0), points_possible: 50, submission_types: ["external_tool"], external_tool_tag_attributes: { url: "https://www.gradescope.com/auth/lti/callback" }, html_url: "/courses/102/assignments/22", assignment_group_id: 5, submission: { submitted_at: null, workflow_state: "graded", score: 46 } },
      { id: 23, name: "Project proposal", due_at: at(12, 23, 59), points_possible: 10, submission_types: ["online_text_entry"], html_url: "/courses/102/assignments/23", assignment_group_id: 5, submission: { submitted_at: at(-1, 14, 0), workflow_state: "submitted" } },
      { id: 25, name: "Project checkpoint", due_at: at(20, 23, 59), points_possible: 20, submission_types: ["online_upload"], html_url: "/courses/102/assignments/25", assignment_group_id: 5, submission: { submitted_at: null, workflow_state: "unsubmitted" } },
      { id: 24, name: "Week 6 reading", due_at: null, points_possible: null, submission_types: ["not_graded"], html_url: "/courses/102/assignments/24", assignment_group_id: 6, submission: null },
    ],
  };
  const groups: Record<number, unknown[]> = {
    101: [{ id: 1, name: "Problem sets" }, { id: 2, name: "Lectures" }, { id: 3, name: "Exams" }],
    102: [{ id: 5, name: "Homework" }, { id: 6, name: "Readings" }],
  };
  const modules: Record<number, unknown[]> = {
    101: [
      { id: 301, name: "Week 1: Vectors", position: 1, items: [{ id: 1, title: "Lecture 01 - Vectors.pdf", type: "File", content_id: 5001 }] },
      { id: 302, name: "Week 2: Linear maps", position: 2, items: [{ id: 2, title: "Notes", type: "SubHeader" }, { id: 3, title: "Lecture 02 - Linear maps.pdf", type: "File", content_id: 5002, indent: 1 }, { id: 4, title: "Problem Set 3", type: "Assignment", content_id: 2, html_url: "/courses/101/modules/items/4" }] },
      { id: 303, name: "Week 3: Eigenvalues", position: 3, items: [{ id: 5, title: "Lecture 03 - Eigenvalues.pptx", type: "File", content_id: 5003 }, { id: 6, title: "Office hours", type: "Page", page_url: "office-hours" }, { id: 7, title: "3Blue1Brown: Eigenvectors", type: "ExternalUrl", external_url: "https://www.youtube.com/watch?v=PFDu9oVAE-g" }] },
    ],
    102: [
      { id: 401, name: "Lectures", position: 1, items: [{ id: 11, title: "L1 Asymptotics", type: "File", content_id: 6001 }, { id: 12, title: "L2 Sorting", type: "File", content_id: 6002 }] },
      { id: 402, name: "Homework", position: 2, items_count: 1 },
      { id: 403, name: "Project", position: 3, items: [{ id: 14, title: "Project checkpoint", type: "Assignment", content_id: 25 }, { id: 15, title: "Checkpoint instructions", type: "File", content_id: 6005 }] },
      { id: 404, name: "Exam prep", position: 4, items: [{ id: 16, title: "Final review sheet", type: "File", content_id: 6006 }] },
    ],
  };
  const moduleItems: Record<string, unknown[]> = { "102/402": [{ id: 13, title: "pset2.pdf", type: "File", content_id: 6003 }] };
  const pages: Record<number, Array<{ url: string; title: string; updated_at: string; body: string; front_page?: boolean }>> = {
    101: [{ url: "office-hours", title: "Office hours", updated_at: at(-20), body: '<p>Office hours are Tuesdays 3–5 PM.</p><p><img src="/courses/101/files/5001/preview"></p>' }],
    // CS 161 hides its Pages tab: its pages are found through its home page's links.
    102: [
      {
        url: "cs-161-home",
        title: "CS 161 Home",
        updated_at: at(-40),
        front_page: true,
        body: '<p><a href="/courses/102/pages/lecture-notes">Lecture schedule and notes</a> · <a href="/courses/102/pages/homework-policy?module_item_id=9">Homework policy</a> · <a href="/courses/101/pages/office-hours">MATH 221 office hours</a></p>',
      },
      { url: "lecture-notes", title: "Lecture notes", updated_at: at(-6), body: '<p><a href="/courses/102/files/6007?wrap=1">Lect1.pdf</a> · <a href="/courses/102/pages/cs-161-home">Home</a></p>' },
      { url: "homework-policy", title: "Homework policy", updated_at: at(-30), body: '<p>Submit on Gradescope. Diagram: <a href="/courses/102/files/6004">diagram.png</a></p>' },
    ],
  };
  const events: Record<number, unknown[]> = {
    101: [
      { id: 701, title: "Lecture: Diagonalization", start_at: at(1, 10, 0), end_at: at(1, 11, 0) },
      { id: 702, title: "Office hours", start_at: at(2, 15, 0), end_at: at(2, 17, 0) },
      { id: 703, title: "Midterm 1", start_at: at(9, 19, 0), end_at: at(9, 21, 0), location_name: "Room 120" },
      { id: 704, title: "Midterm review session", start_at: at(8, 18, 0), end_at: at(8, 19, 30) },
    ],
    102: [
      { id: 801, title: "Section", start_at: at(1, 13, 0), end_at: at(1, 14, 0) },
      { id: 802, title: "Final exam", start_at: at(40, 8, 30), end_at: at(40, 11, 30), location_name: "Gym" },
      { id: 803, title: "Homework 3 released", start_at: at(4, 9, 0), end_at: at(4, 9, 0) },
    ],
  };
  const announcements: Record<number, unknown[]> = {
    101: [{ id: 901, title: "Problem Set 3 posted", message: '<p>It\'s <a href="/courses/101/files/5004">here</a>.</p>', posted_at: at(-6, 9, 0) }],
    102: [{ id: 902, title: "Quiz 2 date", message: `<p>Quiz 2 will be held in class on ${new Date(at(16)).toDateString()}.</p>`, posted_at: at(-2, 9, 0) }],
  };
  return { courses, assignments, groups, modules, moduleItems, pages, events, announcements, files, folders, fileById };
}

export function startFakeCanvas(port: number, now = Date.now()): Promise<Server> {
  const data = fakeData(now);
  const app = express();
  let base = `http://localhost:${port}`;

  app.use((req, res, next) => {
    if (req.path.startsWith("/files/") && req.path.endsWith("/download")) return next(); // signed links
    if (req.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
      res.status(401).json({ errors: [{ message: "Invalid access token." }] });
      return;
    }
    next();
  });

  /** Sends a list a page at a time (3 items per page, to exercise pagination). */
  const page = (req: Request, res: Response, list: unknown[]) => {
    const size = 3;
    const n = Math.max(1, Number(req.query.page ?? 1));
    const items = list.slice((n - 1) * size, n * size);
    if (n * size < list.length) {
      const u = new URL(req.originalUrl, base);
      u.searchParams.set("page", String(n + 1));
      res.setHeader("Link", `<${u}>; rel="next", <${base}${req.path}?page=1>; rel="first"`);
    }
    res.json(items);
  };
  const course = (req: Request) => data.courses.find((c) => c.id === Number(req.params.id));
  const fileJson = (f: FakeFile & { course?: number }) => ({
    id: f.id,
    display_name: f.name,
    filename: f.name,
    "content-type": f.type,
    url: f.locked ? "" : `${base}/files/${f.id}/download?verifier=x`,
    size: f.body().length,
    created_at: new Date(now - f.daysAgo * DAY).toISOString(),
    updated_at: new Date(now - f.daysAgo * DAY).toISOString(),
    folder_id: f.folder,
    locked_for_user: !!f.locked,
  });

  app.get("/api/v1/users/self", (_req, res) => res.json({ id: 1, name: "Sample Student" }));
  // The access token expires in five days (so the app's expiry notice shows); an older one is listed too.
  const tokens = [
    { id: 41, purpose: "Cherry", token_hint: FAKE_TOKEN.slice(0, 5), expires_at: new Date(now + 5 * DAY).toISOString(), workflow_state: "active" },
    { id: 40, purpose: "Old script", token_hint: "zzzzz", expires_at: null, workflow_state: "active" },
  ];
  app.get("/api/v1/users/self/user_generated_tokens", (req, res) => page(req, res, tokens));
  app.get("/api/v1/users/self/tokens/:id", (req, res) => {
    const t = tokens.find((x) => String(x.id) === req.params.id || x.token_hint === req.params.id);
    if (!t) return void res.status(404).json({ errors: [{ message: "not found" }] });
    res.json(t);
  });
  app.get("/api/v1/courses", (req, res) => page(req, res, data.courses.map(({ syllabus_body: _s, ...c }) => c)));
  app.get("/api/v1/courses/:id", (req, res) => (course(req) ? res.json(course(req)) : res.status(404).json({ errors: [{ message: "not found" }] })));
  app.get("/api/v1/courses/:id/assignments", (req, res) => page(req, res, data.assignments[Number(req.params.id)] ?? []));
  app.get("/api/v1/courses/:id/assignment_groups", (req, res) => page(req, res, data.groups[Number(req.params.id)] ?? []));
  app.get("/api/v1/courses/:id/modules", (req, res) => page(req, res, data.modules[Number(req.params.id)] ?? []));
  app.get("/api/v1/courses/:id/modules/:mid/items", (req, res) => page(req, res, data.moduleItems[`${req.params.id}/${req.params.mid}`] ?? []));
  app.get("/api/v1/courses/:id/files", (req, res) => {
    // CS 161 hides its Files tab from students, as many courses do.
    if (req.params.id === "102") return void res.status(403).json({ errors: [{ message: "user not authorized to perform that action" }] });
    page(req, res, (data.files[Number(req.params.id)] ?? []).map(fileJson));
  });
  app.get("/api/v1/courses/:id/folders", (req, res) => {
    if (req.params.id === "102") return void res.status(403).json({ errors: [{ message: "user not authorized to perform that action" }] });
    page(req, res, data.folders[Number(req.params.id)] ?? []);
  });
  app.get("/api/v1/courses/:id/files/:fid", (req, res) => {
    const f = data.fileById.get(Number(req.params.fid));
    if (!f || f.course !== Number(req.params.id)) return void res.status(404).json({ errors: [{ message: "not found" }] });
    res.json(fileJson(f));
  });
  app.get("/api/v1/files/:fid", (req, res) => {
    const f = data.fileById.get(Number(req.params.fid));
    if (!f) return void res.status(404).json({ errors: [{ message: "not found" }] });
    res.json(fileJson(f));
  });
  app.get("/files/:fid/download", (req, res) => {
    const f = data.fileById.get(Number(req.params.fid));
    if (!f || f.locked) return void res.status(404).send("not found");
    res.type(f.type).send(f.body());
  });
  app.get("/api/v1/courses/:id/pages", (req, res) => {
    // CS 161 hides its Pages tab, as 18.100B does: no list, though each page still opens.
    if (req.params.id === "102") return void res.status(404).json({ message: "That page has been disabled for this course" });
    page(req, res, (data.pages[Number(req.params.id)] ?? []).map(({ body: _b, ...p }) => p));
  });
  app.get("/api/v1/courses/:id/front_page", (req, res) => {
    const p = (data.pages[Number(req.params.id)] ?? []).find((x) => x.front_page);
    if (!p) return void res.status(404).json({ errors: [{ message: "No front page has been set" }] });
    res.json(p);
  });
  app.get("/api/v1/courses/:id/pages/:url", (req, res) => {
    const p = (data.pages[Number(req.params.id)] ?? []).find((x) => x.url === req.params.url);
    if (!p) return void res.status(404).json({ errors: [{ message: "not found" }] });
    res.json(p);
  });
  const contextCourse = (req: Request) => Number(String([req.query["context_codes[]"]].flat()[0] ?? "").replace("course_", ""));
  app.get("/api/v1/calendar_events", (req, res) => page(req, res, data.events[contextCourse(req)] ?? []));
  app.get("/api/v1/announcements", (req, res) => page(req, res, data.announcements[contextCourse(req)] ?? []));

  return new Promise((resolve) => {
    const server = app.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") base = `http://localhost:${addr.port}`;
      resolve(server);
    });
  });
}

if (process.argv[1] && /fake-canvas\.ts$/.test(process.argv[1])) {
  const port = Number(process.env.PORT ?? 3299);
  void startFakeCanvas(port).then(() => console.log(`Fake Canvas running at http://localhost:${port} (access token: ${FAKE_TOKEN})`));
}
