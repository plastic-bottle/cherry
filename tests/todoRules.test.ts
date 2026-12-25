import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasDone, classifyAssignment, classifyEvent, submissionMethod, toolName } from "../shared/todoRules.ts";

const a = (name: string, extra: Partial<{ points_possible: number | null; submission_types: string[]; is_quiz_assignment: boolean }> = {}) => ({
  name,
  points_possible: 10,
  submission_types: ["online_upload"],
  ...extra,
});

test("problem sets, exams and quizzes are deadlines", () => {
  assert.deepEqual(classifyAssignment(a("Problem Set 3")), { kind: "assignment", hidden: null });
  assert.deepEqual(classifyAssignment(a("Midterm 1", { submission_types: ["on_paper"] })), { kind: "exam", hidden: null });
  assert.deepEqual(classifyAssignment(a("Final Exam", { submission_types: ["none"] })), { kind: "exam", hidden: null });
  assert.equal(classifyAssignment(a("Reading quiz 4", { is_quiz_assignment: true })).kind, "quiz");
  assert.equal(classifyAssignment(a("Final project report")).kind, "assignment");
  assert.equal(classifyAssignment(a("Write test cases for the parser")).kind, "assignment");
});

test("lectures, readings and practice material without points are filtered out", () => {
  assert.match(classifyAssignment(a("Lecture 3 notes", { points_possible: 0, submission_types: ["none"] })).hidden ?? "", /lecture/);
  assert.equal(classifyAssignment(a("Week 6 reading", { points_possible: null, submission_types: ["not_graded"] })).hidden, "Not graded");
  assert.match(classifyAssignment(a("Practice midterm", { points_possible: 0, submission_types: ["none"] })).hidden ?? "", /Practice/);
  // With points, it's graded work, even if it sounds like a reading.
  assert.equal(classifyAssignment(a("Reading response 2", { points_possible: 5 })).hidden, null);
});

test("calendar events: exams and due dates stay, lectures and releases are filtered", () => {
  assert.deepEqual(classifyEvent({ title: "Midterm 1" }), { kind: "exam", hidden: null });
  assert.equal(classifyEvent({ title: "Final exam" }).hidden, null);
  assert.ok(classifyEvent({ title: "Midterm review session" }).hidden);
  assert.ok(classifyEvent({ title: "Lecture: Diagonalization" }).hidden);
  assert.ok(classifyEvent({ title: "Office hours" }).hidden);
  assert.ok(classifyEvent({ title: "Section" }).hidden);
  assert.equal(classifyEvent({ title: "Project proposal due" }).hidden, null);
  assert.ok(classifyEvent({ title: "Homework 3 released" }).hidden);
  assert.equal(classifyEvent({ title: "Quiz 2" }).kind, "quiz");
});

test("only a submission timestamp (or being excused) counts as done", () => {
  assert.ok(canvasDone({ submitted_at: "2026-10-01T12:00:00Z", workflow_state: "submitted" }));
  assert.ok(canvasDone({ submitted_at: "2026-10-01T12:00:00Z", workflow_state: "graded" }));
  assert.equal(canvasDone({ submitted_at: null, workflow_state: "graded", score: 46 }), null, "a grade alone is not a submission");
  assert.equal(canvasDone({ submitted_at: null, workflow_state: "unsubmitted" }), null);
  assert.equal(canvasDone({ submitted_at: "2026-10-01T12:00:00Z", workflow_state: "unsubmitted" }), null);
  assert.equal(canvasDone(null), null);
  assert.equal(canvasDone({ submitted_at: null, workflow_state: "graded", excused: true })?.detail, "Excused on Canvas");
});

test("how work is handed in, and external tools by name", () => {
  assert.deepEqual(submissionMethod({ submission_types: ["external_tool"], external_tool_tag_attributes: { url: "https://www.gradescope.com/auth/lti/callback" } }), {
    method: "external",
    tool: "Gradescope",
  });
  assert.equal(submissionMethod({ submission_types: ["online_upload", "online_text_entry"] }).method, "canvas");
  assert.equal(submissionMethod({ submission_types: ["on_paper"] }).method, "paper");
  assert.equal(submissionMethod({ submission_types: ["none"] }).method, "none");
  // Gradescope launched through Turnitin's server (as at some schools), and Turnitin itself.
  assert.equal(toolName("https://lti.int.turnitin.com/launch/gs-proxy"), "Gradescope");
  assert.equal(toolName("https://api.turnitin.com/api/lti/1p0/assignment"), "Turnitin");
  assert.equal(toolName("https://us.edstem.org/lti"), "Ed");
  assert.equal(toolName("https://www.webwork.example.edu/x"), "Example");
  assert.equal(toolName(null), "an external tool");
});
