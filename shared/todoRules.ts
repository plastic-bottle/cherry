// Turning a course's assignments and calendar events into to-do items: which are real deadlines
// (problem sets, exams) and which aren't (lectures, readings, office hours), how each is handed in,
// and whether Canvas has a record that it was.
//
// Submissions err on the side of "not done": an item is checked off automatically only when Canvas
// has a submission with a timestamp (or the item is excused). A grade alone doesn't count (paper
// exams and missing work get grades too), and neither does anything an external tool such as
// Gradescope knows but hasn't told Canvas.
import type { CanvasAssignment, CanvasEvent, CanvasSubmission, CourseSnapshot } from "./canvas.ts";
import { linkFiles } from "./fileLinks.ts";
import { htmlToText, linkedFileIds, webLinks } from "./html.ts";
import { applyInstructed, instructedTodoItems } from "./instructed.ts";
import type { AiLinkState, CustomItem, ExamProposal, InstructedState, ItemFields, SubmitMethod, TodoItem, TodoKind, TodoOverride } from "./types.ts";

const EXAM = /\b(exam|midterm|mid-term|prelim)s?\b|\bfinal\b(?!\s+(project|paper|report|presentation|essay|draft|version|submission|code|writeup|write-up))|\btests?\b(?!\s*(cases?|suites?|bench|harness|files?))/i;
const QUIZ = /\bquiz(zes)?\b/i;
/** Material about an exam that isn't the exam. */
const NOT_EXAM = /\b(practice|review|solutions?|sample|old|past|prep|preparation|wrapper|corrections?|regrades?|study\s+guide|reflection|formula\s+sheet|cheat\s*sheet|logistics|seating|room|grades?)\b/i;
const LECTURE = /\b(lecture|lec|lectures|class\s+(notes|session|meeting)|slides|readings?|recordings?|videos?|attendance|office\s+hours?|oh|recitations?|sections?|tutorials?|seminars?|lab\s+sections?|no\s+class|holiday|break|discussion\s+sections?)\b|^lec\s*\d|^l\d+\b/i;
const DUE = /\b(due|deadline)\b/i;
const DEADLINE = /\b(problem\s*sets?|psets?|p-sets?|homeworks?|hw\s*\d*|assignments?|projects?|proposals?|reports?|papers?|essays?|presentations?|submissions?|milestones?|drafts?|labs?\s*\d+|checkpoints?)\b/i;
/** Calendar notes that something became available, not that it's due. */
const RELEASED = /\b(released?|posted|out|available|opens?|assigned)\b/i;

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || null : null);
/** The site a Canvas address is on ("canvas.example.edu"). */
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** What kind of item an assignment is, and why it's filtered out, if it is. */
export function classifyAssignment(a: Pick<CanvasAssignment, "name" | "points_possible" | "submission_types" | "is_quiz_assignment">): {
  kind: TodoKind;
  hidden: string | null;
} {
  const name = a.name;
  const examLike = EXAM.test(name) && !NOT_EXAM.test(name);
  const kind: TodoKind = examLike ? "exam" : a.is_quiz_assignment || (QUIZ.test(name) && !NOT_EXAM.test(name)) ? "quiz" : "assignment";
  const types = a.submission_types ?? [];
  const noPoints = !a.points_possible;
  const noSubmission = types.length === 0 || types.every((t) => t === "none" || t === "not_graded");
  if (kind === "assignment") {
    if (types.includes("not_graded") && noPoints) return { kind, hidden: "Not graded" };
    if (LECTURE.test(name) && noPoints && noSubmission) return { kind, hidden: "Looks like a lecture or reading, not a deadline" };
    if (NOT_EXAM.test(name) && EXAM.test(name) && noPoints && noSubmission) return { kind, hidden: "Practice or review material, not a deadline" };
  }
  return { kind, hidden: null };
}

/** What kind of item a calendar event is, and why it's filtered out (most events are lectures, sections…). */
export function classifyEvent(e: Pick<CanvasEvent, "title">): { kind: TodoKind; hidden: string | null } {
  const t = e.title;
  if (EXAM.test(t) && !NOT_EXAM.test(t)) return { kind: "exam", hidden: null };
  if (QUIZ.test(t) && !NOT_EXAM.test(t)) return { kind: "quiz", hidden: null };
  if (DUE.test(t)) return { kind: "event", hidden: null };
  if (LECTURE.test(t)) return { kind: "event", hidden: "Looks like a lecture, section or office hours" };
  if (DEADLINE.test(t) && !RELEASED.test(t)) return { kind: "event", hidden: null };
  if (DEADLINE.test(t)) return { kind: "event", hidden: "Says when something is released, not when it's due" };
  return { kind: "event", hidden: "A calendar event, not a deadline" };
}

const CUTOFF = /\b(cut-?off|late\s+(deadline|cutoff|submissions?))\b/i;
/** "W3 Reading Out", "Lab 2 released": a release, said at the end of the title. */
const OUT_AT_END = /\b(out|released?|posted|available|opens?|assigned)\s*$/i;

/**
 * What kind of item an event from a course website's calendar feed is. Feeds made for deadlines
 * ("1.234 W0 Reading Due") put releases and late cutoffs next to them; those aren't listed, and
 * anything due counts as a deadline (on Canvas calendars, most events aren't).
 */
export function classifyFeedEvent(title: string): { kind: TodoKind; hidden: string | null } {
  if (CUTOFF.test(title)) return { kind: "assignment", hidden: "The late cutoff, after the deadline" };
  if (OUT_AT_END.test(title) && !DUE.test(title)) return { kind: "event", hidden: "Says when something is released, not when it's due" };
  const c = classifyEvent({ title });
  if (c.kind === "event" && !c.hidden) return { kind: "assignment", hidden: null };
  return c;
}

/** The external tool's name, from its launch URL ("Gradescope", "Piazza"…). */
export function toolName(url: string | null | undefined): string {
  if (!url) return "an external tool";
  let host = "";
  let path = "";
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^www\./, "");
    path = u.pathname;
  } catch {
    return "an external tool";
  }
  if (/gradescope/.test(host)) return "Gradescope";
  // Turnitin owns Gradescope; schools on Gradescope's newer Canvas connection launch it through
  // Turnitin's server (https://lti.int.turnitin.com/launch/gs-proxy).
  if (/turnitin/.test(host) && /gs-proxy|gradescope/i.test(path)) return "Gradescope";
  if (/quiz-lti|quizzes-next|quiz\.instructure/.test(host)) return "New Quizzes";
  if (/turnitin/.test(host)) return "Turnitin";
  if (/piazza/.test(host)) return "Piazza";
  if (/edstem/.test(host)) return "Ed";
  if (/codepost/.test(host)) return "codePost";
  if (/prairielearn/.test(host)) return "PrairieLearn";
  if (/webassign/.test(host)) return "WebAssign";
  if (/pearson|mylab|mastering/.test(host)) return "Pearson";
  if (/mcgraw|connect\./.test(host)) return "McGraw Hill Connect";
  if (/zybooks/.test(host)) return "zyBooks";
  return host.split(".").slice(-2, -1)[0]?.replace(/^./, (c) => c.toUpperCase()) || host;
}

const ONLINE = new Set(["online_upload", "online_text_entry", "online_url", "media_recording", "student_annotation", "online_quiz", "discussion_topic"]);

export function submissionMethod(a: Pick<CanvasAssignment, "submission_types" | "external_tool_tag_attributes">): { method: SubmitMethod; tool?: string } {
  const types = a.submission_types ?? [];
  if (types.includes("external_tool")) return { method: "external", tool: toolName(a.external_tool_tag_attributes?.url) };
  if (types.some((t) => ONLINE.has(t))) return { method: "canvas" };
  if (types.includes("on_paper")) return { method: "paper" };
  return { method: "none" };
}

const shortDate = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Whether Canvas has a record of the work being handed in. Only a submission with a timestamp
 * counts (or the item being excused); a grade on its own does not.
 */
export function canvasDone(sub: CanvasSubmission | null | undefined): { at: number | null; detail: string } | null {
  if (!sub) return null;
  if (sub.excused) return { at: null, detail: "Excused on Canvas" };
  const at = ms(sub.submitted_at);
  if (at && sub.workflow_state && ["submitted", "graded", "pending_review"].includes(sub.workflow_state)) {
    return { at, detail: `Submitted on Canvas ${shortDate(at)}` };
  }
  return null;
}

const localDay = (t: number) => new Date(t).toDateString();
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? []);

function similar(a: string, b: string): boolean {
  const wa = words(a);
  const wb = words(b);
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common > 0 && common >= Math.min(wa.size, wb.size) / 2;
}

export interface TodoInput {
  snapshots: CourseSnapshot[];
  overrides: Record<string, TodoOverride>;
  custom: CustomItem[];
  proposals: ExamProposal[];
  /** Files the AI linked, by item id. */
  aiLinks?: AiLinkState["links"];
  /** Items from course websites (shared/webItems.ts). */
  web?: TodoItem[];
  /** What following the user's instructions for each course came to, by course id (shared/instructed.ts). */
  instructed?: Record<number, InstructedState>;
}

/** Every to-do item, before grouping (the client groups them by time). */
export function buildTodo({ snapshots, overrides, custom, proposals, aiLinks = {}, web = [], instructed = {} }: TodoInput): TodoItem[] {
  const items: TodoItem[] = [...web];
  for (const s of snapshots) if (instructed[s.course.id]) items.push(...instructedTodoItems(s.course.id, instructed[s.course.id]));
  for (const s of snapshots) {
    const cid = s.course.id;
    const groups = new Map(s.groups.map((g) => [g.id, g.name]));
    const links = linkFiles(s);
    for (const a of s.assignments) {
      const { kind, hidden } = classifyAssignment(a);
      // An assignment group named "Lectures" or "Readings" with nothing to hand in: not a deadline.
      const group = a.assignment_group_id != null ? groups.get(a.assignment_group_id) : undefined;
      const groupHidden =
        !hidden && kind === "assignment" && group && LECTURE.test(group) && !a.points_possible ? `In the “${group}” group, with no points` : null;
      const { method, tool } = submissionMethod(a);
      const sub = a.submission ?? null;
      const text = htmlToText(a.description);
      items.push({
        id: `a${a.id}`,
        courseId: cid,
        title: a.name,
        kind,
        due: ms(a.due_at),
        url: a.html_url,
        points: a.points_possible ?? null,
        method,
        tool,
        canvas: sub
          ? {
              submittedAt: ms(sub.submitted_at),
              state: sub.workflow_state,
              excused: !!sub.excused,
              missing: !!sub.missing,
              late: !!sub.late,
              graded: sub.workflow_state === "graded" || sub.score != null,
              score: sub.score ?? null,
            }
          : null,
        done: canvasDone(sub) ? { by: "canvas", ...canvasDone(sub)! } : null,
        hidden: hidden || groupHidden ? { by: "rule", reason: (hidden || groupHidden)! } : null,
        source: "assignment",
        descriptionText: text ? text.slice(0, 2000) : undefined,
        files: links.get(a.id) ?? [],
        links: webLinks(a.description, hostOf(a.html_url)),
      });
    }
    for (const e of s.events) {
      const { kind, hidden } = classifyEvent(e);
      const text = htmlToText(e.description);
      items.push({
        id: `e${e.id}`,
        courseId: cid,
        title: e.title,
        kind,
        due: ms(e.start_at),
        end: ms(e.end_at),
        allDay: !!e.all_day,
        location: e.location_name || null,
        url: e.html_url ?? null,
        method: "none",
        canvas: null,
        done: null,
        hidden: hidden ? { by: "rule", reason: hidden } : null,
        source: "event",
        descriptionText: text ? text.slice(0, 2000) : undefined,
        files: linkedFileIds(e.description)
          .filter((id) => s.files[id])
          .map((id) => ({ docId: `f${id}`, role: "file" as const, by: "canvas" as const, why: "Linked in the event's description" })),
      });
    }
  }

  for (const p of proposals) {
    if (p.status !== "accepted") continue;
    items.push({
      id: `x${p.id}`,
      courseId: p.courseId,
      title: p.title,
      kind: "exam",
      due: p.start,
      end: p.end,
      allDay: p.allDay,
      location: p.location,
      method: "none",
      canvas: null,
      done: null,
      hidden: null,
      source: "exam-ai",
      found: { where: p.where, quote: p.quote },
    });
  }
  for (const c of custom) {
    items.push({
      id: `c${c.id}`,
      courseId: c.courseId,
      ...(c.courseLabel ? { courseLabel: c.courseLabel } : {}),
      title: c.title,
      kind: c.kind,
      due: c.due,
      allDay: c.allDay,
      method: "none",
      canvas: null,
      done: null,
      hidden: null,
      source: "custom",
    });
  }

  // A calendar event for an exam that is also an assignment (same course, same day, similar name) is shown once.
  const examAssignments = items.filter((i) => i.source === "assignment" && i.kind === "exam" && i.due && !i.hidden);
  for (const i of items) {
    if (i.source !== "event" || i.kind !== "exam" || !i.due || i.hidden) continue;
    const twin = examAssignments.find((a) => a.courseId === i.courseId && localDay(a.due!) === localDay(i.due!) && similar(a.title, i.title));
    if (twin) i.hidden = { by: "rule", reason: `The same exam as the assignment “${twin.title}”` };
  }

  // Files the AI found for items the rules had none for (still in the course).
  const docIds = new Map(snapshots.map((s) => [s.course.id, new Set([...Object.keys(s.files).map((id) => `f${id}`), ...s.pages.map((p) => `p${s.course.id}:${p.url}`)])]));
  for (const i of items) {
    const found = aiLinks[i.id]?.filter((l) => i.courseId !== null && docIds.get(i.courseId)?.has(l.docId));
    if (!found?.length) continue;
    const files = i.files ?? [];
    for (const l of found) if (!files.some((f) => f.docId === l.docId)) files.push({ docId: l.docId, role: l.role, by: "ai", why: `Found by the AI: ${l.why}` });
    i.files = files.sort((x, y) => Number(x.role === "solutions") - Number(y.role === "solutions"));
  }

  // The user's instructions for a course change the rules' decisions for it.
  applyInstructed(items, instructed);

  // The user's changes win.
  for (const i of items) {
    const o = overrides[i.id];
    if (!o) continue;
    if (o.hidden === true) i.hidden = { by: "user", reason: "Hidden by you" };
    else if (o.hidden === false) i.hidden = null;
    if (o.done === true) i.done = { by: "user", at: o.doneAt ?? null, detail: "Marked done by you" };
    else if (o.done === false) i.done = null;
    if (o.edit) {
      // Keep what each changed field was, so the item can show it and the change can be undone.
      const edited: Partial<ItemFields> = {};
      for (const k of ["title", "kind", "due", "allDay"] as const) {
        if (o.edit[k] === undefined || o.edit[k] === (i[k] ?? (k === "allDay" ? false : undefined))) continue;
        (edited as Record<string, unknown>)[k] = i[k] ?? (k === "allDay" ? false : null);
        (i as unknown as Record<string, unknown>)[k] = o.edit[k];
      }
      if (Object.keys(edited).length) i.edited = edited;
    }
    if (o.removeFiles?.length || o.addFiles?.length) {
      const files = (i.files ?? []).filter((f) => !o.removeFiles?.includes(f.docId));
      for (const docId of o.addFiles ?? []) {
        if (!files.some((f) => f.docId === docId)) files.push({ docId, role: "file", by: "you", why: "Linked by you" });
      }
      i.files = files;
    }
  }
  return items;
}
