// "Find exam dates": the AI reads each course's syllabus, calendar, announcements and schedule-like
// files, and proposes the exam dates it finds, which fresh conversations then check until one changes
// nothing (checkLoop.ts). Nothing is added to the to-do list until the user accepts a proposal.
import crypto from "node:crypto";
import { z } from "zod";
import { runAgent, type AgentTool } from "../../core/server/claudeCode.ts";
import type { Job } from "../../core/server/jobs.ts";
import { htmlToText } from "../../shared/html.ts";
import { buildTodo } from "../../shared/todoRules.ts";
import type { ExamProposal } from "../../shared/types.ts";
import { courseDocs } from "../library.ts";
import { getSettings } from "../settings.ts";
import { readAiLinks, readExamState, readSnapshots, readTodoState, writeExamState } from "../store.ts";
import type { CheckRecord } from "../../shared/aiCheck.ts";
import { agentBase, jobHooks, prepareDocs, readRootsFor, removeWorkDir, workDirFor } from "./agentKit.ts";
import { changeLines, changesField, checkerNudge, checkerOpening, checkerSystem, checkUntilClean, loose, sameEntries } from "./checkLoop.ts";

const SCHEDULE_FILE = /syllabus|schedule|calendar|course\s*info|logistics|overview|policies|exam|midterm|final|outline|planning/i;

const when = (t: number | null, allDay = false) =>
  t === null
    ? "no date"
    : new Date(t).toLocaleString("en-US", allDay ? { weekday: "short", year: "numeric", month: "short", day: "numeric" } : { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n[… cut]` : s);

const SYSTEM = `You find exam dates for a student's courses: midterms, finals, in-class tests, quizzes that count as exams, and similar. You are given each course's syllabus, calendar events, announcements and assignment list, and you can read schedule-like files.

Report only exams whose date you actually found in the material, with an exact short quote showing it. Don't guess dates, don't infer a date from a week number unless the material maps that week to dates, and don't report review sessions, practice exams, solutions, or exam logistics as exams. If an exam's time or place is given, include it. If a later announcement changes an exam's date, report the new date and quote the announcement. When an exam is already listed as known, don't report it again.

Dates and times are in the student's local time zone. When you've gone through the material, call submit_exam_dates once with everything you found (an empty list if there is nothing new).`;

export async function findExamDates(job: Job, courseIds?: number[]) {
  const settings = getSettings();
  const snapshots = readSnapshots(settings.courseIds).filter((s) => !courseIds?.length || courseIds.includes(s.course.id));
  if (!snapshots.length) throw new Error("Sync your courses first.");
  const workDir = workDirFor(`exams-${job.id}`);
  const state = readExamState();
  const todo = buildTodo({ snapshots, ...readTodoState(), proposals: state.proposals, aiLinks: readAiLinks().links });

  const sections: string[] = [];
  const files: string[] = [];
  for (const s of snapshots) {
    const c = s.course;
    const known = todo
      .filter((i) => i.courseId === c.id && i.kind === "exam" && !i.hidden)
      .map((i) => `- ${i.title}: ${when(i.due, i.allDay)}`);
    const dismissed = state.proposals.filter((p) => p.courseId === c.id && p.status === "dismissed").map((p) => `- ${p.title}: ${when(p.start, p.allDay)}`);
    const events = s.events
      .slice(0, 300)
      .map((e) => `- ${e.title}: ${when(e.start_at ? Date.parse(e.start_at) : null, !!e.all_day)}${e.location_name ? ` (${e.location_name})` : ""}`);
    const anns = [...s.announcements]
      .sort((a, b) => (b.posted_at ?? "").localeCompare(a.posted_at ?? ""))
      .slice(0, 40)
      .map((a) => `### ${a.title} (posted ${when(a.posted_at ? Date.parse(a.posted_at) : null)})\n${clip(htmlToText(a.message), 1500)}`);
    const assignments = s.assignments.slice(0, 250).map((a) => `- ${a.name}: due ${when(a.due_at ? Date.parse(a.due_at) : null)}`);
    const candidates = courseDocs(s).filter((d) => SCHEDULE_FILE.test(d.name) && d.path && ["pdf", "text", "office", "html"].includes(d.type));
    const prepared = prepareDocs(
      candidates.slice(0, 12).map((d) => d.id),
      workDir,
    ).docs;
    files.push(...prepared.map((p) => p.file));
    sections.push(
      [
        `## Course ${c.id}: ${c.name} (${c.course_code})`,
        c.term?.name ? `Term: ${c.term.name}${c.term.start_at ? `, ${when(Date.parse(c.term.start_at), true)} to ${c.term.end_at ? when(Date.parse(c.term.end_at), true) : "?"}` : ""}` : "",
        `### Exams already known (don't report these)\n${known.join("\n") || "(none)"}`,
        dismissed.length ? `### Dates the student rejected before (don't report these)\n${dismissed.join("\n")}` : "",
        `### Syllabus\n${clip(htmlToText(c.syllabus_body), 30_000) || "(empty)"}`,
        `### Calendar events\n${events.join("\n") || "(none)"}`,
        `### Assignments\n${assignments.join("\n") || "(none)"}`,
        `### Announcements, newest first\n${anns.join("\n\n") || "(none)"}`,
        `### Schedule-like files you can read\n${prepared.map((p) => `- ${p.doc.name} (${p.form}): ${p.file}`).join("\n") || "(none)"}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
  }

  const courseIdSet = new Set(snapshots.map((s) => s.course.id));
  // The tool the AI submits the exam dates with; a checker's also says what it changed.
  const examsTool = (checking: boolean) => {
    let out: { result: RawExam[]; changes: string[] } | null = null;
    const tool: AgentTool = {
      name: "submit_exam_dates",
      description: "Submit the exam dates you found (an empty list if none). Call it once, at the end.",
      input: z.object({
        exams: z.array(
          z.object({
            course_id: z.number().int().describe("The course's id, from its heading"),
            title: z.string().describe("The exam's name, e.g. 'Midterm 1'"),
            date: z.string().describe("YYYY-MM-DD"),
            start_time: z.string().optional().describe("HH:MM, 24-hour, local time; omit if not given"),
            end_time: z.string().optional().describe("HH:MM, 24-hour, local time; omit if not given"),
            location: z.string().optional(),
            where: z.string().describe("Where you found it: 'Syllabus', 'Announcement: <title>', 'Calendar', or a file name"),
            quote: z.string().describe("A short exact quote from the material that gives the date"),
          }),
        ),
        ...(checking ? { changes: changesField } : {}),
      }),
      run: async (args) => {
        const exams = args.exams as RawExam[];
        const problems = examProblems(exams, courseIdSet);
        if (problems.length) return { content: `Nothing was saved; fix these and submit again:\n${problems.join("\n")}`, isError: true };
        out = { result: exams, changes: changeLines(args.changes) };
        return { content: `Saved ${exams.length} exam date${exams.length === 1 ? "" : "s"}.` };
      },
    };
    return { tool, result: () => out };
  };

  const opening = `Today is ${when(Date.now(), true)}.\n\n${sections.join("\n\n---\n\n")}`;
  // Finds the exam dates, or (given a list) checks a list found.
  const find = async (checking?: { current: RawExam[]; earlier: string[] }) => {
    const t = examsTool(!!checking);
    await runAgent({
      ...agentBase(workDir),
      system: checking ? checkerSystem(SYSTEM, "submit_exam_dates") : SYSTEM,
      opening: checking ? checkerOpening(opening, checking.current, checking.earlier) : opening,
      mcpServer: "course_desk",
      tools: [t.tool],
      readRoots: files.length ? readRootsFor(workDir) : undefined,
      maxTurns: 30 + files.length * 3,
      nudge: checking ? checkerNudge("submit_exam_dates") : "Please finish by calling submit_exam_dates with the exam dates you found (an empty list if there are none).",
      finished: () => t.result() !== null,
      hooks: jobHooks(job),
      signal: job.signal,
    });
    const r = t.result();
    if (!r) throw new Error(checking ? "The AI didn't finish checking the exam dates." : "The AI didn't finish looking for exam dates.");
    return r;
  };

  let checked: { result: RawExam[]; check: CheckRecord };
  try {
    job.status(`Reading ${snapshots.length === 1 ? snapshots[0].course.name : `${snapshots.length} courses`}…`);
    const first = await find();
    checked = await checkUntilClean(
      first.result,
      async (current, pass, earlier) => {
        job.status(`Checking the exam dates found${pass > 1 ? ` (check ${pass})` : ""}…`);
        return find({ current, earlier });
      },
      sameExams,
      job.signal,
    );
  } finally {
    removeWorkDir(workDir);
  }
  const found = checked.result.map(toProposal);

  // Keep only dates that are new: not already proposed, accepted or dismissed for that course and day.
  const fresh = readExamState();
  const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
  const added = found.filter(
    (p) =>
      !fresh.proposals.some((q) => q.courseId === p.courseId && sameDay(q.start, p.start) && q.title.toLowerCase() === p.title.toLowerCase()) &&
      !todo.some((i) => i.courseId === p.courseId && i.kind === "exam" && !i.hidden && i.due && sameDay(i.due, p.start)),
  );
  fresh.proposals.push(...added);
  fresh.checkedAt = Date.now();
  fresh.check = checked.check;
  writeExamState(fresh);
  return { added: added.length, found: found.length };
}

/** An exam date as the AI submits it. */
export interface RawExam {
  course_id: number;
  title: string;
  date: string;
  start_time?: string;
  end_time?: string;
  location?: string;
  where: string;
  quote: string;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{1,2}):(\d{2})$/;

function examProblems(exams: RawExam[], courseIds: Set<number>): string[] {
  const problems: string[] = [];
  exams.forEach((e, i) => {
    if (!courseIds.has(e.course_id)) problems.push(`Exam ${i + 1}: unknown course ${e.course_id}.`);
    else if (!DATE.test(e.date)) problems.push(`Exam ${i + 1}: the date must be YYYY-MM-DD.`);
    else if ((e.start_time && !TIME.test(e.start_time)) || (e.end_time && !TIME.test(e.end_time))) problems.push(`Exam ${i + 1}: times must be HH:MM.`);
    else if (!e.quote.trim()) problems.push(`Exam ${i + 1}: give the quote that shows the date.`);
  });
  return problems;
}

function toProposal(e: RawExam): ExamProposal {
  const d = DATE.exec(e.date)!;
  const st = e.start_time ? TIME.exec(e.start_time) : null;
  const et = e.end_time ? TIME.exec(e.end_time) : null;
  const [y, mo, da] = [Number(d[1]), Number(d[2]) - 1, Number(d[3])];
  return {
    id: crypto.randomBytes(5).toString("hex"),
    courseId: e.course_id,
    title: e.title.trim().slice(0, 160),
    start: new Date(y, mo, da, st ? Number(st[1]) : 0, st ? Number(st[2]) : 0).getTime(),
    end: et ? new Date(y, mo, da, Number(et[1]), Number(et[2])).getTime() : null,
    allDay: !st,
    location: e.location?.trim() || null,
    where: e.where.trim().slice(0, 160),
    quote: e.quote.trim().slice(0, 500),
    status: "proposed",
    foundAt: Date.now(),
  };
}

/** The same exam dates: course, name, day, times and place. */
export const sameExams = (a: RawExam[], b: RawExam[]) =>
  sameEntries(a, b, (e) => [e.course_id, loose(e.title), e.date, e.start_time ?? "", e.end_time ?? "", loose(e.location)].join("|"));
