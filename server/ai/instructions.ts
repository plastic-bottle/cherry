// Following the user's instructions for a course (Settings → Instructions for the AI, by course). After a
// sync, for each course with instructions, the AI reads an outline of the course on Canvas (its modules and
// what's in them, its assignments, calendar events, pages and announcements, with their text) and the
// to-do list's items for it, and does what the instructions ask: adds items ("a task for each reading with
// a date in its title, due that day"), takes items the rules listed off the list, or puts ones they hid on
// it. Each item it adds must quote the course material its date comes from, word for word, or it's sent
// back, so a date can't be made up; the changes are then checked by fresh conversations until one
// changes nothing (checkLoop.ts). It works from Canvas's text, not the files' contents.
//
// Courses without instructions are left as the rules make them. A course is looked at again only when its
// instructions or its material change, so a sync with nothing new costs nothing.
import crypto from "node:crypto";
import { z } from "zod";
import { runAgent, type AgentTool } from "../../core/server/claudeCode.ts";
import { startJob, type Job } from "../../core/server/jobs.ts";
import { readJson, writeJson } from "../../core/server/jsonStore.ts";
import type { JobInfo } from "../../core/shared/types.ts";
import type { CourseSnapshot } from "../../shared/canvas.ts";
import { displayName } from "../../shared/docs.ts";
import { htmlToText } from "../../shared/html.ts";
import { buildTodo } from "../../shared/todoRules.ts";
import type { Doc, InstructedInfo, InstructedState, InstructedTask, TodoItem, TodoKind } from "../../shared/types.ts";
import { courseDocs } from "../library.ts";
import { INSTRUCTED_FILE } from "../paths.ts";
import { aiReady, getSettings } from "../settings.ts";
import { readAiLinks, readExamState, readSnapshots } from "../store.ts";
import { webItemsForTodo } from "../web/websites.ts";
import { checkNote, type CheckRecord } from "../../shared/aiCheck.ts";
import { agentBase, jobHooks, removeWorkDir, workDirFor } from "./agentKit.ts";
import { changeLines, changesField, checkerNudge, checkerOpening, checkerSystem, checkUntilClean, loose, sameEntries } from "./checkLoop.ts";

type States = Record<string, InstructedState>;
export const readInstructedStates = (): States => readJson<States>(INSTRUCTED_FILE, {});
const writeStates = (s: States) => writeJson(INSTRUCTED_FILE, s);
const empty = (): InstructedState => ({ hash: null, ranAt: null, error: null, tasks: [], hide: {}, show: {}, unable: [] });

/** What following the instructions came to, for the courses that have instructions now (for the to-do list). */
export function instructedForTodo(): Record<number, InstructedState> {
  const instructions = getSettings().courseInstructions;
  const states = readInstructedStates();
  const out: Record<number, InstructedState> = {};
  for (const id of Object.keys(instructions)) if (states[id]) out[Number(id)] = states[id];
  return out;
}

// ------------------------------------------------------------------ the course's material

const when = (t: number | null) => (t === null ? "no date" : new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }));
const whenTime = (t: number | null) =>
  t === null ? "no date" : new Date(t).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)} […]` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
export const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();

export interface Section {
  /** Where it is on Canvas: "Module: Unit 3: Privacy", "Assignments", "Page: Schedule"… */
  where: string;
  text: string;
}

/** An outline of the course on Canvas: what the AI reads, and what its quotes must come from. */
export function courseMaterial(s: CourseSnapshot): { sections: Section[]; docs: Doc[] } {
  const docs = courseDocs(s);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const sections: Section[] = [];
  const groups = new Map(s.groups.map((g) => [g.id, g.name]));

  for (const m of s.modules) {
    const lines = (m.items ?? []).map((it) => {
      const doc =
        it.type === "File" && it.content_id != null ? byId.get(`f${it.content_id}`) : it.type === "Page" && it.page_url ? byId.get(`p${s.course.id}:${it.page_url}`) : undefined;
      const what = it.type === "SubHeader" ? "heading" : it.type === "ExternalUrl" ? "link" : it.type.toLowerCase();
      const posted = doc?.createdAt ? `, posted ${when(doc.createdAt)}` : "";
      return `- ${it.title}  (${what}${doc ? `, ${doc.id}` : ""}${posted})`;
    });
    if (lines.length) sections.push({ where: `Module: ${m.name}`, text: lines.join("\n") });
  }
  if (s.assignments.length) {
    sections.push({
      where: "Assignments",
      text: s.assignments
        .slice(0, 250)
        .map((a) => {
          const group = a.assignment_group_id != null ? groups.get(a.assignment_group_id) : undefined;
          const desc = oneLine(htmlToText(a.description));
          return [
            `- ${a.name}  (due ${whenTime(ms(a.due_at))}${a.points_possible ? `, ${a.points_possible} points` : ""}${group ? `, group "${group}"` : ""})`,
            desc ? `  ${clip(desc, 300)}` : "",
          ]
            .filter(Boolean)
            .join("\n");
        })
        .join("\n"),
    });
  }
  if (s.events.length) {
    sections.push({
      where: "Calendar",
      text: s.events
        .slice(0, 300)
        .map((e) => `- ${e.title}  (${e.all_day ? when(ms(e.start_at)) : whenTime(ms(e.start_at))}${e.location_name ? `, ${e.location_name}` : ""})`)
        .join("\n"),
    });
  }
  for (const p of s.pages.slice(0, 30)) {
    const text = oneLine(htmlToText(p.body));
    sections.push({ where: `Page: ${p.title}`, text: text ? clip(text, 2500) : "(empty)" });
  }
  for (const a of [...s.announcements].sort((x, y) => (y.posted_at ?? "").localeCompare(x.posted_at ?? "")).slice(0, 25)) {
    sections.push({ where: `Announcement: ${a.title} (posted ${when(ms(a.posted_at))})`, text: clip(oneLine(htmlToText(a.message)), 800) || "(empty)" });
  }
  const loose = docs.filter((d) => d.kind === "file" && !d.places.some((p) => p.startsWith("Module:")));
  if (loose.length) {
    sections.push({
      where: "Files not in a module",
      text: loose
        .slice(0, 200)
        .map((d) => `- ${displayName(d)}  (file, ${d.id}${d.createdAt ? `, posted ${when(d.createdAt)}` : ""})`)
        .join("\n"),
    });
  }
  return { sections, docs };
}

export const materialText = (sections: Section[]) => sections.map((x) => `### ${x.where}\n${x.text}`).join("\n\n");

/** What the AI would work from; when it hasn't changed since the last run, there's nothing to do. */
export const instructedHash = (instructions: string, sections: Section[]) =>
  crypto.createHash("sha256").update(JSON.stringify([instructions, materialText(sections)])).digest("hex").slice(0, 16);

/** The course's items as the rules (and websites) make them, before any instructions or the user's own changes. */
function rulesView(s: CourseSnapshot): TodoItem[] {
  const web = webItemsForTodo().filter((i) => i.courseId === s.course.id);
  return buildTodo({ snapshots: [s], overrides: {}, custom: [], proposals: readExamState().proposals, aiLinks: readAiLinks().links, web }).filter(
    (i) => i.courseId === s.course.id,
  );
}

// ------------------------------------------------------------------ checking the AI's changes

export interface ProposedChanges {
  add: Array<{ title: string; kind: "deadline" | "quiz" | "exam" | "event"; date: string; time: string | null; quote: string; file: string | null }>;
  hide: Array<{ item: string; reason: string }>;
  show: Array<{ item: string; reason: string }>;
  /** What the instructions ask that these changes can't do. */
  cant_do?: string[];
}

/** Problems with the AI's changes: bad dates, quotes that aren't in the material, items or files that don't exist. */
export function checkChanges(c: ProposedChanges, sections: Section[], docIds: Set<string>, listed: Set<string>, ruleHidden: Set<string>): string[] {
  const material = normalize(materialText(sections));
  const problems: string[] = [];
  c.add.forEach((a, n) => {
    const where = `Item ${n + 1} to add (${a.title})`;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a.date);
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) problems.push(`${where}: the date must be YYYY-MM-DD.`);
    if (a.time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(a.time)) problems.push(`${where}: the time must be HH:MM (24-hour), or null.`);
    if (!a.title.trim()) problems.push(`${where}: give it a title.`);
    if (!a.quote.trim() || !material.includes(normalize(a.quote))) problems.push(`${where}: the quote isn't in the course outline word for word. Copy the exact words its date comes from.`);
    if (a.file !== null && !docIds.has(a.file)) problems.push(`${where}: there's no file ${a.file}; give a file id from the outline (like f123), or null.`);
  });
  c.hide.forEach((h) => {
    if (!listed.has(h.item)) problems.push(`Hiding ${h.item}: it isn't one of the items on the list for this course.`);
  });
  c.show.forEach((sh) => {
    if (!ruleHidden.has(sh.item)) problems.push(`Showing ${sh.item}: it isn't one of the items the rules hid for this course.`);
  });
  return problems;
}

const KIND: Record<ProposedChanges["add"][number]["kind"], TodoKind> = { deadline: "assignment", quiz: "quiz", exam: "exam", event: "event" };
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const localDay = (t: number) => new Date(t).toDateString();

/** The AI's items to add; one that's the same as before (same day, similar title) keeps its id and when it was first added. */
export function toTasks(add: ProposedChanges["add"], sections: Section[], docs: Doc[], previous: InstructedTask[], now = Date.now()): InstructedTask[] {
  const taken = new Set<string>();
  return add.map((a) => {
    const [y, mo, d] = a.date.split("-").map(Number);
    const [h, mi] = a.time ? a.time.split(":").map(Number) : [0, 0];
    const due = new Date(y, mo - 1, d, h, mi).getTime();
    const w = words(a.title);
    const same = previous.find((p) => {
      if (taken.has(p.uid) || localDay(p.due) !== localDay(due)) return false;
      const pw = words(p.title);
      return [...w].filter((x) => pw.has(x)).length >= Math.max(1, Math.min(w.size, pw.size) / 2);
    });
    const uid = same?.uid ?? crypto.randomBytes(5).toString("hex");
    taken.add(uid);
    const quote = oneLine(a.quote).slice(0, 300);
    const doc = a.file ? docs.find((x) => x.id === a.file) : undefined;
    return {
      uid,
      title: a.title.trim().slice(0, 160),
      kind: KIND[a.kind],
      due,
      allDay: a.time === null,
      quote,
      where: sections.find((x) => normalize(x.text).includes(normalize(quote)) || normalize(x.where).includes(normalize(quote)))?.where ?? "the course",
      docId: doc?.id,
      url: doc?.canvasUrl ?? null,
      addedAt: same?.addedAt ?? now,
    };
  });
}

// ------------------------------------------------------------------ running the AI

const SYSTEM = `You change a university student's to-do list for one of their courses, following the student's own instructions for that course. The list is built by rules from the course on Canvas; the instructions say how this course should differ.

You're given the instructions, an outline of the course on Canvas (its modules and what's in them, assignments, calendar events, pages, announcements and files), and the list's items for the course: the ones on the list, and the ones its rules hid, with why.

Do what the instructions ask, and nothing else:
- add items: for each, give a short clear title as the course names the thing ("Reading: Rachels, Why Privacy Is Important"); its kind (deadline for anything to do by a date, such as a reading or a problem set; quiz; exam; or event); its date (YYYY-MM-DD) and time (HH:MM, 24-hour, or null when the material gives none; when the material gives no year, use the year that puts the date in this course's term); quote: the words in the outline its date comes from, copied exactly (one line, at most 200 characters; for something named with its date, its name); and file: the id of the course file it's about (like f123) when there is one, or null;
- hide items on the list (by their id) that the instructions say don't belong there, with a short reason;
- show items the rules hid (by their id) that the instructions say do belong there, with a short reason.

Adding, hiding and showing items is all you can do. If the instructions ask for anything else (such as attaching links to items, or changing how items look), list it in cant_do, in a few words saying what was asked ("attach the link under each assignment"), rather than leaving it out without a word.

Only use dates the material states; leaving an item out is better than guessing. Don't add an item that's already on the list. When you're done, call submit_changes once with all of it (empty lists for what the instructions don't ask for, and for cant_do when you could do everything).`;

const today = () => new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

async function followCourse(job: Job, s: CourseSnapshot, instructions: string, sections: Section[], docs: Doc[], previous: InstructedState): Promise<Omit<InstructedState, "hash" | "ranAt" | "error">> {
  const items = rulesView(s);
  const onList = items.filter((i) => !i.hidden);
  const ruleHidden = items.filter((i) => i.hidden?.by === "rule");
  const line = (i: TodoItem) => `- ${i.id}: ${i.title}  (${i.kind === "assignment" ? "deadline" : i.kind}, ${i.due === null ? "no date" : i.allDay ? when(i.due) : whenTime(i.due)})`;
  const docIds = new Set(docs.map((d) => d.id));
  const listed = new Set(onList.map((i) => i.id));
  const hidden = new Set(ruleHidden.map((i) => i.id));
  // The tool the AI submits the changes with; a checker's also says what it changed.
  const changesTool = (checking: boolean) => {
    let out: { result: ProposedChanges; changes: string[] } | null = null;
    const tool: AgentTool = {
      name: "submit_changes",
      description: "Submit the changes to the course's to-do list (empty lists for what the instructions don't ask for). Call it once, at the end.",
      input: z.object({
        add: z.array(
          z.object({
            title: z.string(),
            kind: z.enum(["deadline", "quiz", "exam", "event"]),
            date: z.string().describe("YYYY-MM-DD"),
            time: z.string().nullable().describe("HH:MM, 24-hour; null when the material gives no time"),
            quote: z.string().describe("The words in the outline its date comes from, copied exactly"),
            file: z.string().nullable().describe("The id of the course file it's about (like f123), or null"),
          }),
        ),
        hide: z.array(z.object({ item: z.string().describe("The item's id"), reason: z.string() })),
        show: z.array(z.object({ item: z.string().describe("The item's id"), reason: z.string() })),
        cant_do: z.array(z.string()).describe("What the instructions ask that adding, hiding or showing items can't do, in a few words each; empty if nothing"),
        ...(checking ? { changes: changesField } : {}),
      }),
      run: async (args) => {
        const { changes, ...rest } = args;
        const c = rest as unknown as ProposedChanges;
        const problems = checkChanges(c, sections, docIds, listed, hidden);
        if (problems.length) return { content: `Nothing was saved; fix these and submit everything again:\n${problems.join("\n")}`, isError: true };
        out = { result: c, changes: changeLines(changes) };
        return { content: `Saved: ${c.add.length} to add, ${c.hide.length} to hide, ${c.show.length} to show.` };
      },
    };
    return { tool, result: () => out };
  };
  const code = s.course.course_code || s.course.name;
  const workDir = workDirFor(`instructions-${job.id}-${s.course.id}`);
  const opening = [
    `Today is ${today()}. The course: ${code}: ${s.course.name}.`,
    `The student's instructions for this course:\n"""\n${instructions}\n"""`,
    `## The course on Canvas\n\n${materialText(sections)}`,
    `## The to-do list for this course\n\n### On the list\n${onList.map(line).join("\n") || "(nothing)"}\n\n### Hidden by the list's rules\n${ruleHidden.map((i) => `${line(i)}: ${i.hidden!.reason}`).join("\n") || "(nothing)"}`,
  ].join("\n\n");
  // Follows the instructions, or (given changes) checks changes made by following them.
  const follow = async (checking?: { current: ProposedChanges; earlier: string[] }) => {
    const t = changesTool(!!checking);
    await runAgent({
      ...agentBase(workDir),
      effort: "medium",
      system: checking ? checkerSystem(SYSTEM, "submit_changes") : SYSTEM,
      opening: checking ? checkerOpening(opening, checking.current, checking.earlier) : opening,
      mcpServer: "course_desk",
      tools: [t.tool],
      maxTurns: 8,
      nudge: checking
        ? checkerNudge("submit_changes")
        : "Please finish by calling submit_changes with the changes (empty lists for what the instructions don't ask for, and for cant_do when you could do everything).",
      finished: () => t.result() !== null,
      hooks: jobHooks(job),
      signal: job.signal,
    });
    const r = t.result();
    if (!r) throw new Error(`The AI didn't finish ${checking ? "checking its changes" : "following your instructions"} for ${code}.`);
    return r;
  };
  let found: { result: ProposedChanges; check: CheckRecord };
  try {
    job.status(`Following your instructions for ${code}…`);
    const first = await follow();
    found = await checkUntilClean(
      first.result,
      async (current, pass, earlier) => {
        job.status(`Checking the changes for ${code}${pass > 1 ? ` (check ${pass})` : ""}…`);
        return follow({ current, earlier });
      },
      sameChanges,
      job.signal,
    );
  } finally {
    removeWorkDir(workDir);
  }
  const c = found.result;
  const reasons = (list: Array<{ item: string; reason: string }>) => Object.fromEntries(list.map((x) => [x.item, oneLine(x.reason).slice(0, 200) || "as you asked"]));
  const unable = [...new Set((c.cant_do ?? []).map((x) => oneLine(x).slice(0, 200)).filter(Boolean))].slice(0, 5);
  return { tasks: toTasks(c.add, sections, docs, previous.tasks), hide: reasons(c.hide), show: reasons(c.show), unable, check: found.check };
}

/** The same changes to the list: what's added (by title, kind, date and file), hidden and shown. */
export const sameChanges = (a: ProposedChanges, b: ProposedChanges) =>
  sameEntries(a.add, b.add, (x) => [loose(x.title), x.kind, x.date, x.time ?? "", x.file ?? ""].join("|")) &&
  sameEntries(a.hide, b.hide, (x) => x.item) &&
  sameEntries(a.show, b.show, (x) => x.item);

interface PendingCourse {
  snapshot: CourseSnapshot;
  instructions: string;
  sections: Section[];
  docs: Doc[];
  hash: string;
}

/** Courses with instructions whose instructions or material changed since the AI last followed them (all of them, forced). */
export function pendingCourses(force = false): PendingCourse[] {
  const s = getSettings();
  const states = readInstructedStates();
  return readSnapshots(s.courseIds).flatMap((snapshot) => {
    const instructions = s.courseInstructions[String(snapshot.course.id)];
    if (!instructions?.trim()) return [];
    const { sections, docs } = courseMaterial(snapshot);
    const hash = instructedHash(instructions, sections);
    if (!force && states[snapshot.course.id]?.hash === hash) return [];
    return [{ snapshot, instructions, sections, docs, hash }];
  });
}

export async function followInstructions(job: Job, force = false): Promise<{ courses: number; added: number }> {
  let courses = 0;
  let added = 0;
  const failed = new Map<number, string>();
  // Instructions saved while this runs are picked up before it ends (but a course that failed waits for the next sync).
  for (let pass = 0; pass < 3; pass++) {
    const pending = pendingCourses(force && pass === 0).filter((p) => !failed.has(p.snapshot.course.id));
    if (!pending.length) break;
    for (const [i, p] of pending.entries()) {
      const code = p.snapshot.course.course_code || p.snapshot.course.name;
      job.progress(i, pending.length, code);
      const states = readInstructedStates();
      const previous = states[p.snapshot.course.id] ?? empty();
      try {
        const result = await followCourse(job, p.snapshot, p.instructions, p.sections, p.docs, previous);
        writeStates({ ...readInstructedStates(), [p.snapshot.course.id]: { ...result, hash: p.hash, ranAt: Date.now(), error: null } });
        courses++;
        added += result.tasks.length;
      } catch (err) {
        if (job.signal.aborted) throw err;
        // Keep what it came to last time, and try again after the next sync.
        writeStates({ ...readInstructedStates(), [p.snapshot.course.id]: { ...previous, ranAt: Date.now(), error: err instanceof Error ? err.message : String(err) } });
        failed.set(p.snapshot.course.id, code);
      }
    }
  }
  if (failed.size) throw new Error(`Couldn't follow your instructions for ${[...failed.values()].join(", ")}. The details are in Settings.`);
  return { courses, added };
}

export function startInstructions(force = false): JobInfo {
  return startJob("instructions", "instructions", "Following your course instructions", (job) => followInstructions(job, force));
}

/** After a sync, or instructions saved: follow the ones that need it, if there's an API key. */
export function maybeStartInstructions() {
  if (!aiReady()) return;
  if (pendingCourses().length) startInstructions();
}

/** Each course with instructions, and how following them went (for Settings). */
export function instructedInfos(): InstructedInfo[] {
  const s = getSettings();
  const states = readInstructedStates();
  const pending = new Set(pendingCourses().map((p) => p.snapshot.course.id));
  return Object.keys(s.courseInstructions).map((id) => {
    const st = states[id] ?? empty();
    return {
      courseId: Number(id),
      ranAt: st.ranAt,
      error: st.error,
      added: st.tasks.length,
      hidden: Object.keys(st.hide).length,
      shown: Object.keys(st.show).length,
      unable: st.unable ?? [],
      checkNote: checkNote(st.check),
      pending: pending.has(Number(id)),
    };
  });
}
