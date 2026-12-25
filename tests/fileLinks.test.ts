// Kinds of material and linking files to assignments, on names like the ones real courses use.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CourseSnapshot, SnapshotFile } from "../shared/canvas.ts";
import { docKind, itemRef } from "../shared/docKinds.ts";
import { linkFiles } from "../shared/fileLinks.ts";

test("kinds of material, from names, module titles and modules", () => {
  assert.equal(docKind(["Lecture 22 Scaffold.pdf"]), "lecture");
  assert.equal(docKind(["Lecture 2 Slides.pdf"]), "lecture");
  assert.equal(docKind(["1_001_Problem_Set_6__F26_.pdf"]), "pset");
  assert.equal(docKind(["1_001_Problem_Set_1__F26_KEY.pdf"]), "solutions");
  assert.equal(docKind(["5_111_Practice_Problems_Compendium__F26_Exam2_Solutions.pdf"]), "solutions");
  assert.equal(docKind(["5_111_Lectures_1_8_Study_Guide__F26_-1.pdf"]), "exam", "a study guide is review, though it says Lectures");
  assert.equal(docKind(["exam2_review_fa26-2.pptx"]), "exam");
  assert.equal(docKind(["5_111_Syllabus_and_Course_Policies__F26_.pdf"]), "info");
  assert.equal(docKind(["pset3.pdf"]), "pset");
  // The module's title tells more than the file name.
  assert.equal(docKind(["PHIL Intro to Ethics V2.pptx", "Lecture Slides Sep 14.pptx"]), "lecture");
  assert.equal(docKind(["Midterm 2025.pdf", "Sample midterm from last year (2025).pdf"]), "exam");
  assert.equal(docKind(["kelly bias ch1.pdf"]), "reading");
  assert.equal(docKind(["Recitation1.pdf"]), "recitation");
  // Nothing in the name: the module decides; slides files default to lectures.
  assert.equal(docKind(["Blocking Kiwifarms.pdf"], ["Module: Unit 4: Fairness and Bias readings"]), "reading");
  assert.equal(docKind(["PHIL Utilitarianism.pptx"]), "lecture");
  assert.equal(docKind(["notes from nowhere.zip".replace("notes ", "")]), "other");
});

test("what numbered item a name refers to", () => {
  assert.deepEqual(itemRef("Problem Set #6"), { kind: "pset", n: 6 });
  assert.deepEqual(itemRef("1_001_Problem_Set_6__F26_.pdf"), { kind: "pset", n: 6 });
  assert.deepEqual(itemRef("pset6.pdf"), { kind: "pset", n: 6 });
  assert.deepEqual(itemRef("Homework 6"), { kind: "pset", n: 6 });
  assert.deepEqual(itemRef("HW06 – graphs.pdf"), { kind: "pset", n: 6 });
  assert.deepEqual(itemRef("Writing Assignment 1"), { kind: "writing", n: 1 });
  assert.deepEqual(itemRef("REAL First Writing Assignment.pdf"), { kind: "writing", n: 1 });
  assert.deepEqual(itemRef("Exam 2"), { kind: "exam", n: 2 });
  assert.equal(itemRef("Lecture Slides Sep 14.pptx"), null, "a date isn't a number");
  assert.equal(itemRef("Midterm 2025.pdf"), null, "nor is a year");
});

// A course like 1.001: each week's module lists the assignments, then their files.
function chem(): CourseSnapshot {
  const file = (id: number, name: string, module: string): SnapshotFile => ({
    id,
    name,
    contentType: "application/pdf",
    size: 1000,
    createdAt: null,
    updatedAt: null,
    locked: false,
    folder: null,
    places: [`Module: ${module}`],
    path: `C/${name}`,
  });
  const files = [
    file(1, "Lecture 22 Scaffold.pdf", "Week 9"),
    file(2, "1_001_Problem_Set_6__F26_.pdf", "Week 9"),
    file(3, "1_001_Problem_Set_5__F26_.pdf", "Week 8"),
    file(4, "1_001_Problem_Set_5__F26_KEY.pdf", "Week 8"),
    file(5, "Exam_2_Materials.pdf", "Week 7"),
    file(6, "Lecture 19 Scaffold.pdf", "Week 8"),
  ];
  const a = (id: number, name: string, description: string | null = null) => ({ id, name, due_at: null, submission_types: ["external_tool"], html_url: "", description });
  return {
    course: { id: 9, name: "Chemistry", course_code: "1.001" },
    syncedAt: 0,
    assignments: [
      a(100, "Problem Set #6"),
      a(101, "Online Problem Set #6"),
      a(102, "Problem Set #5"),
      a(103, "Lecture 22: pH"),
      a(104, "Exam 2", '<a href="/courses/9/files/5">materials</a>'),
      a(105, "Problem Set #7"),
    ],
    groups: [],
    modules: [
      {
        id: 1,
        name: "Week 8",
        items: [
          { id: 1, title: "Problem Set #5", type: "Assignment", content_id: 102 },
          { id: 2, title: "1_001_Problem_Set_5__F26_.pdf", type: "File", content_id: 3 },
          { id: 3, title: "1_001_Problem_Set_5__F26_KEY.pdf", type: "File", content_id: 4 },
          { id: 4, title: "Lecture 19 Scaffold.pdf", type: "File", content_id: 6 },
        ],
      },
      {
        id: 2,
        name: "Week 9",
        items: [
          { id: 5, title: "Lecture 22: pH", type: "Assignment", content_id: 103 },
          { id: 6, title: "Lecture 22 Scaffold.pdf", type: "File", content_id: 1 },
          { id: 7, title: "Online Problem Set #6", type: "Assignment", content_id: 101 },
          { id: 8, title: "Problem Set #6", type: "Assignment", content_id: 100 },
          { id: 9, title: "1_001_Problem_Set_6__F26_.pdf", type: "File", content_id: 2 },
        ],
      },
    ],
    events: [],
    announcements: [],
    pages: [],
    files: Object.fromEntries(files.map((f) => [f.id, f])),
    filesTab: false,
  };
}

test("a problem set's file, found next to it in its module", () => {
  const links = linkFiles(chem());
  const of = (aid: number) => links.get(aid)!.map((l) => `${l.docId}:${l.role}:${l.by}`);
  assert.deepEqual(of(100), ["f2:file:match"], "Problem Set #6 gets its PDF");
  assert.match(links.get(100)![0].why, /“Week 9” module/);
  assert.deepEqual(of(101), [], "the online problem set doesn't take the PDF");
  assert.deepEqual(of(102), ["f3:file:match", "f4:solutions:match"], "the key is linked as solutions, after the file");
  assert.deepEqual(of(103), ["f1:file:match"], "lecture scaffolds go with their lecture");
  assert.deepEqual(of(104), ["f5:file:canvas"], "links in the description come from Canvas");
  assert.deepEqual(of(105), [], "nothing for a problem set whose file isn't posted yet");
});

test("by name alone when there are no modules (Homework 6 and pset6.pdf)", () => {
  const s = chem();
  s.modules = [];
  s.files = { 7: { ...s.files[2], id: 7, name: "pset7.pdf", places: ["Announcement: PS7 is out"] } };
  s.assignments = [{ id: 1, name: "Homework 7", due_at: null, submission_types: ["online_upload"], html_url: "" }];
  assert.deepEqual(
    linkFiles(s).get(1)!.map((l) => l.docId),
    ["f7"],
  );
});
