// The AI reading course websites that have no calendar feed: it goes through the pages' text and
// lists the deadlines on them, each with the words on the page its date comes from. A quote that
// isn't on the page word for word is sent back to be fixed, so a date can't be made up, and the list is
// then checked by fresh conversations until one changes nothing (checkLoop.ts). It runs after a sync
// (unless turned off in Settings) only for websites whose pages changed since it last read them.
import crypto from "node:crypto";
import { z } from "zod";
import { runAgent, type AgentTool } from "../../core/server/claudeCode.ts";
import { startJob, type Job } from "../../core/server/jobs.ts";
import type { JobInfo } from "../../core/shared/types.ts";
import type { TodoKind, WebItem, WebSource } from "../../shared/types.ts";
import { siteName } from "../../shared/webItems.ts";
import { aiReady, getSettings } from "../settings.ts";
import { courseLabel, readPages, readWebState, webSources, writeWebState, type Page } from "../web/websites.ts";
import type { CheckRecord } from "../../shared/aiCheck.ts";
import { agentBase, jobHooks, removeWorkDir, workDirFor } from "./agentKit.ts";
import { changeLines, changesField, checkerNudge, checkerOpening, checkerSystem, checkUntilClean, loose, sameEntries } from "./checkLoop.ts";

const SYSTEM = `You read a university course's website and list the deadlines on it, so they can go on the student's to-do list.

List everything the student has to hand in, complete or sit for by a date: problem sets, homework, labs, projects and their parts, readings or reading questions with a due date, check-offs, quizzes and exams. Leave out lectures, recitations, office hours, release dates ("out", "posted"), holidays, and anything without a date.

For each deadline give:
- title: short, as the course names it ("Problem Set 3", "Lab 2: Bacon Number", "Reading: Flood Fill", "Midterm 1");
- kind: exam, quiz, or deadline for everything else;
- date (YYYY-MM-DD) and time (HH:MM, 24-hour) as the page gives them; time null when the page gives none. If the page writes no year, use the year that puts the date in the current term;
- quote: the words on the page the date comes from, copied exactly, including the date as written (one line, at most 200 characters);
- page: the number of the page it's on.

Only list dates the page states; leaving one out is better than guessing. When you've gone through every page, call submit_deadlines once with the whole list (an empty list if there are none).`;

const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();

export interface ProposedDeadline {
  title: string;
  kind: "deadline" | "quiz" | "exam";
  date: string;
  time: string | null;
  quote: string;
  page: number;
}

/** Problems with the AI's list: bad dates, pages that don't exist, quotes that aren't on the page. */
export function checkDeadlines(list: ProposedDeadline[], pages: Page[]): string[] {
  const texts = pages.map((p) => normalize(p.text));
  const problems: string[] = [];
  list.forEach((d, n) => {
    const where = `Deadline ${n + 1} (${d.title})`;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.date);
    if (!m || Number.isNaN(new Date(+m[1], +m[2] - 1, +m[3]).getTime()) || +m[2] > 12 || +m[3] > 31) problems.push(`${where}: the date must be YYYY-MM-DD.`);
    if (d.time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time)) problems.push(`${where}: the time must be HH:MM (24-hour), or null.`);
    if (!Number.isInteger(d.page) || d.page < 1 || d.page > pages.length) problems.push(`${where}: there is no page ${d.page}.`);
    else if (!d.quote.trim() || !texts[d.page - 1].includes(normalize(d.quote))) problems.push(`${where}: the quote isn't on page ${d.page} word for word. Copy the exact words from the page.`);
  });
  return problems;
}

const KIND: Record<ProposedDeadline["kind"], TodoKind> = { deadline: "assignment", quiz: "quiz", exam: "exam" };
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const localDay = (t: number) => new Date(t).toDateString();

/** The AI's deadlines as website items; one that's the same as before (same day, similar title) keeps its id. */
export function toWebItems(list: ProposedDeadline[], pages: Page[], previous: WebItem[]): WebItem[] {
  const taken = new Set<string>();
  return list.map((d) => {
    const [y, mo, day] = d.date.split("-").map(Number);
    const [h, mi] = d.time ? d.time.split(":").map(Number) : [0, 0];
    const due = new Date(y, mo - 1, day, h, mi).getTime();
    const w = words(d.title);
    const same = previous.find((p) => {
      if (taken.has(p.uid) || p.due === null || localDay(p.due) !== localDay(due)) return false;
      const pw = words(p.title);
      const common = [...w].filter((x) => pw.has(x)).length;
      return common >= Math.max(1, Math.min(w.size, pw.size) / 2);
    });
    const uid = same?.uid ?? crypto.randomBytes(5).toString("hex");
    taken.add(uid);
    return {
      uid,
      title: d.title.trim().slice(0, 160),
      kind: KIND[d.kind],
      due,
      allDay: d.time === null,
      url: pages[d.page - 1]?.url ?? null,
      hidden: null,
      quote: d.quote.trim().replace(/\s+/g, " ").slice(0, 300),
      page: pages[d.page - 1]?.url,
    };
  });
}

/** Websites without a feed whose pages changed since the AI last read them. */
export function pendingPages(): WebSource[] {
  return webSources().filter((s) => {
    const st = readWebState(s.id);
    return st.kind === "page" && st.pageHash !== null && st.pageHash !== st.readHash;
  });
}

const today = () => new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

/** The tool the AI submits the deadlines with; a checker's also says what it changed. */
function deadlinesTool(pages: Page[], checking: boolean) {
  let out: { list: ProposedDeadline[]; changes: string[] } | null = null;
  const tool: AgentTool = {
    name: "submit_deadlines",
    description: "Submit the deadlines on the website (an empty list if there are none). Call it once, at the end.",
    input: z.object({
      deadlines: z.array(
        z.object({
          title: z.string(),
          kind: z.enum(["deadline", "quiz", "exam"]),
          date: z.string().describe("YYYY-MM-DD"),
          time: z.string().nullable().describe("HH:MM, 24-hour; null when the page gives no time"),
          quote: z.string().describe("The words on the page the date comes from, copied exactly"),
          page: z.number().int().describe("The page's number"),
        }),
      ),
      ...(checking ? { changes: changesField } : {}),
    }),
    run: async (args) => {
      const list = args.deadlines as ProposedDeadline[];
      const problems = checkDeadlines(list, pages);
      if (problems.length) return { content: `Nothing was saved; fix these and submit the whole list again:\n${problems.join("\n")}`, isError: true };
      out = { list, changes: changeLines(args.changes) };
      return { content: `Saved ${list.length} deadline${list.length === 1 ? "" : "s"}.` };
    },
  };
  return { tool, result: () => out };
}

/** The same deadlines, as far as the to-do list is concerned. */
export const sameDeadlines = (a: ProposedDeadline[], b: ProposedDeadline[]) => sameEntries(a, b, (d) => [loose(d.title), d.kind, d.date, d.time ?? "", d.page].join("|"));

async function readWebsite(job: Job, source: WebSource): Promise<number> {
  const state = readWebState(source.id);
  const pages = readPages(source.id);
  const hash = state.pageHash;
  if (!pages.length) return 0;
  const site = siteName(source.url);
  const workDir = workDirFor(`web-${job.id}-${source.id}`);
  const opening = [
    `Today is ${today()}. The course: ${courseLabel(source)}. The website: ${source.url}`,
    ...pages.map((p, i) => `## Page ${i + 1}: ${p.title || p.url}\n${p.url}\n\n${p.text}`),
  ].join("\n\n");
  // Reads the website, or (given a list) checks a list read from it.
  const read = async (checking?: { list: ProposedDeadline[]; earlier: string[] }) => {
    const t = deadlinesTool(pages, !!checking);
    await runAgent({
      ...agentBase(workDir),
      effort: "low",
      system: checking ? checkerSystem(SYSTEM, "submit_deadlines") : SYSTEM,
      opening: checking ? checkerOpening(opening, checking.list, checking.earlier) : opening,
      mcpServer: "course_desk",
      tools: [t.tool],
      maxTurns: 8,
      nudge: checking ? checkerNudge("submit_deadlines") : "Please finish by calling submit_deadlines with the deadlines you found (an empty list if none).",
      finished: () => t.result() !== null,
      hooks: jobHooks(job),
      signal: job.signal,
    });
    const r = t.result();
    if (!r) throw new Error(`The AI didn't finish ${checking ? "checking the deadlines from" : "reading"} ${site}.`);
    return r;
  };
  let found: { result: ProposedDeadline[]; check: CheckRecord };
  try {
    job.status(`Reading ${site}…`);
    const first = await read();
    found = await checkUntilClean(
      first.list,
      async (list, pass, earlier) => {
        job.status(`Checking the deadlines from ${site}${pass > 1 ? ` (check ${pass})` : ""}…`);
        const r = await read({ list, earlier });
        return { result: r.list, changes: r.changes };
      },
      sameDeadlines,
      job.signal,
    );
  } finally {
    removeWorkDir(workDir);
  }
  const latest = readWebState(source.id);
  writeWebState(source.id, { ...latest, readHash: hash, items: toWebItems(found.result, pages, state.items), check: found.check });
  return found.result.length;
}

export async function readWebsitePages(job: Job): Promise<{ websites: number; deadlines: number }> {
  const pending = pendingPages();
  let deadlines = 0;
  for (const [i, s] of pending.entries()) {
    job.progress(i, pending.length, siteName(s.url));
    deadlines += await readWebsite(job, s);
  }
  return { websites: pending.length, deadlines };
}

export function startWebReading(): JobInfo {
  return startJob("webpages", "webpages", "Reading course websites", readWebsitePages);
}

/** After a sync, or a website added: have the AI read changed pages, if that's on and there's an API key. */
export function maybeStartWebReading() {
  if (!getSettings().aiReadPages) return;
  if (!aiReady()) return;
  if (pendingPages().length) startWebReading();
}
