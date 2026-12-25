// The AI pass for linking files to to-do items: for open items the rules found no file for
// (shared/fileLinks.ts), the AI reads each course's list of files (names, the titles modules give
// them, modules, dates; not their contents) and links the ones that clearly go with an item: its
// handout and answer key, or, for an exam, its review material. Fresh conversations then check the
// links until one changes nothing (checkLoop.ts).
//
// It runs after each sync (unless turned off in Settings), or from the to-do list. An item is looked
// at again only when it or its course's files change, so a sync with nothing new costs nothing.
import crypto from "node:crypto";
import { z } from "zod";
import { runAgent, type AgentTool } from "../../core/server/claudeCode.ts";
import { startJob, type Job } from "../../core/server/jobs.ts";
import type { JobInfo } from "../../core/shared/types.ts";
import { displayName } from "../../shared/docs.ts";
import { DOC_KINDS } from "../../shared/docKinds.ts";
import type { CourseSnapshot } from "../../shared/canvas.ts";
import { htmlToText } from "../../shared/html.ts";
import { buildTodo } from "../../shared/todoRules.ts";
import type { AiLinkState, Doc, TodoItem } from "../../shared/types.ts";
import { courseDocs } from "../library.ts";
import { aiReady, getSettings } from "../settings.ts";
import { readAiLinks, readExamState, readSnapshots, readTodoState, writeAiLinks } from "../store.ts";
import type { CheckRecord } from "../../shared/aiCheck.ts";
import { agentBase, jobHooks, removeWorkDir, workDirFor } from "./agentKit.ts";
import { changeLines, changesField, checkerNudge, checkerOpening, checkerSystem, checkUntilClean, sameEntries } from "./checkLoop.ts";

const DAY = 86400_000;
const KIND_LABEL = Object.fromEntries(DOC_KINDS.map((k) => [k.id, k.label.toLowerCase()]));

/** Open items worth finding files for: not done or hidden, still to come, and without a file. */
export function wantsFiles(i: TodoItem, now: number): boolean {
  if (i.courseId === null || i.hidden || i.done) return false;
  if (!(i.source === "assignment" || (i.kind === "exam" && i.source !== "web"))) return false;
  if (i.due !== null ? i.due < now - 2 * DAY : i.source !== "assignment") return false;
  return !(i.files ?? []).some((f) => f.role === "file");
}

/** What the AI would see for an item; when it hasn't changed since the AI last looked, it needn't look again. */
export function signature(i: TodoItem, docs: Doc[], removed: string[]): string {
  const h = crypto.createHash("sha256");
  h.update(JSON.stringify([i.title, i.due, docs.map((d) => d.id).sort(), [...removed].sort()]));
  return h.digest("hex").slice(0, 16);
}

interface Pending {
  item: TodoItem;
  sig: string;
}

/**
 * The items the AI should look at now, with each course's documents. `built`: the to-do list just
 * built from these snapshots and the saved state (as `todoData` has), so it isn't built twice.
 */
export function pendingLinks(now = Date.now(), built?: { snapshots: CourseSnapshot[]; items: TodoItem[] }): { pending: Pending[]; docsByCourse: Map<number, Doc[]> } {
  const state = readTodoState();
  const ai = readAiLinks();
  const snapshots = built?.snapshots ?? readSnapshots(getSettings().courseIds);
  const items = built?.items ?? buildTodo({ snapshots, ...state, proposals: readExamState().proposals, aiLinks: ai.links });
  const docsByCourse = new Map(snapshots.map((s) => [s.course.id, courseDocs(s).filter((d) => d.path)]));
  const pending: Pending[] = [];
  for (const i of items) {
    if (!wantsFiles(i, now)) continue;
    const docs = docsByCourse.get(i.courseId!) ?? [];
    if (!docs.length) continue;
    const sig = signature(i, docs, state.overrides[i.id]?.removeFiles ?? []);
    if (ai.considered[i.id] !== sig) pending.push({ item: i, sig });
  }
  return { pending, docsByCourse };
}

const SYSTEM = `You link a university student's to-do items to the course files that go with them, so the student can open the right file from their to-do list.

For each item you're given, find the course files that clearly belong to it:
- an assignment or problem set: its handout (the questions) and, if posted, its answer key or solutions;
- an exam or quiz: its review material, such as practice exams and their solutions, study guides, review slides and formula sheets.

Judge from the file names, the titles modules give them, the modules they're in, when they were posted, and the item's description. Link a file only when you are confident it belongs to that item. Lecture slides or readings from the same week are not an assignment's files, and leaving an item without files is better than linking a wrong one. Don't link files the student removed.

When you've gone through every item, call submit_file_links once with all the links (an empty list if there are none).`;

const when = (t: number | null) => (t === null ? "no date" : new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }));

function describe(pending: Pending[], docsByCourse: Map<number, Doc[]>, removedOf: (id: string) => string[]): string {
  const byCourse = new Map<number, Pending[]>();
  for (const p of pending) byCourse.set(p.item.courseId!, [...(byCourse.get(p.item.courseId!) ?? []), p]);
  const snaps = new Map(readSnapshots(getSettings().courseIds).map((s) => [s.course.id, s]));
  const sections: string[] = [];
  for (const [cid, list] of byCourse) {
    const s = snaps.get(cid);
    const docs = docsByCourse.get(cid) ?? [];
    const name = (id: string) => {
      const d = docs.find((x) => x.id === id);
      return d ? displayName(d) : id;
    };
    const items = list.map(({ item: i }) => {
      const a = i.source === "assignment" ? s?.assignments.find((x) => `a${x.id}` === i.id) : undefined;
      const module = a ? s?.modules.find((m) => (m.items ?? []).some((it) => it.type === "Assignment" && it.content_id === a.id))?.name : undefined;
      const desc = a?.description ? htmlToText(a.description).slice(0, 500) : i.descriptionText?.slice(0, 500);
      return [
        `- item ${i.id}: ${i.title} (${i.kind}, ${i.due ? `due ${when(i.due)}` : "no due date"}${module ? `, in module "${module}"` : ""})`,
        desc ? `  description: ${desc.replace(/\s+/g, " ")}` : "",
        i.files?.length ? `  already linked: ${i.files.map((f) => name(f.docId)).join("; ")}` : "",
        removedOf(i.id).length ? `  removed by the student (don't link): ${removedOf(i.id).map(name).join("; ")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    });
    const files = [...docs]
      .sort((x, y) => x.groupOrder - y.groupOrder || (x.createdAt ?? 0) - (y.createdAt ?? 0))
      .map((d) => `- ${d.id}: ${displayName(d)}${d.titles.length ? ` (file "${d.name}")` : ""} | ${KIND_LABEL[d.docKind]} | ${d.group} | posted ${when(d.createdAt)}`);
    sections.push(`## ${s?.course.course_code ?? cid}: ${s?.course.name ?? ""}\n\n### Items\n${items.join("\n")}\n\n### Files\n${files.join("\n")}`);
  }
  return sections.join("\n\n---\n\n");
}

export async function findFileLinks(job: Job): Promise<{ items: number; linked: number }> {
  const { pending, docsByCourse } = pendingLinks();
  if (!pending.length) return { items: 0, linked: 0 };
  const overrides = readTodoState().overrides;
  const removedOf = (id: string) => overrides[id]?.removeFiles ?? [];
  const byId = new Map(pending.map((p) => [p.item.id, p]));

  // The tool the AI submits the links with; a checker's also says what it changed.
  const linksTool = (checking: boolean) => {
    let out: { result: RawLink[]; changes: string[] } | null = null;
    const tool: AgentTool = {
      name: "submit_file_links",
      description: "Submit the files that go with the items (an empty list if none). Call it once, at the end.",
      input: z.object({
        links: z.array(
          z.object({
            item_id: z.string().describe("The item's id, e.g. a485491"),
            doc_id: z.string().describe("The file's id from the course's list, e.g. f7040725"),
            role: z.enum(["file", "solutions"]).describe("solutions for an answer key or solutions; file otherwise"),
            why: z.string().describe("A few words on why it belongs to the item"),
          }),
        ),
        ...(checking ? { changes: changesField } : {}),
      }),
      run: async (args) => {
        const links = args.links as RawLink[];
        const problems: string[] = [];
        for (const [n, l] of links.entries()) {
          const p = byId.get(l.item_id);
          const doc = p ? docsByCourse.get(p.item.courseId!)?.find((d) => d.id === l.doc_id) : undefined;
          if (!p) problems.push(`Link ${n + 1}: no item ${l.item_id} in the list.`);
          else if (!doc) problems.push(`Link ${n + 1}: ${l.doc_id} isn't one of the files of that item's course.`);
          else if (removedOf(l.item_id).includes(l.doc_id)) problems.push(`Link ${n + 1}: the student removed ${l.doc_id} from that item.`);
        }
        if (problems.length) return { content: `Nothing was saved; fix these and submit again:\n${problems.join("\n")}`, isError: true };
        out = { result: links, changes: changeLines(args.changes) };
        return { content: `Saved ${links.length} link${links.length === 1 ? "" : "s"}.` };
      },
    };
    return { tool, result: () => out };
  };

  const workDir = workDirFor(`links-${job.id}`);
  const opening = `Today is ${when(Date.now())}.\n\n${describe(pending, docsByCourse, removedOf)}`;
  // Finds the links, or (given links) checks links found.
  const find = async (checking?: { current: RawLink[]; earlier: string[] }) => {
    const t = linksTool(!!checking);
    await runAgent({
      ...agentBase(workDir),
      // Matching names is a light task.
      effort: "low",
      system: checking ? checkerSystem(SYSTEM, "submit_file_links") : SYSTEM,
      opening: checking ? checkerOpening(opening, checking.current, checking.earlier) : opening,
      mcpServer: "course_desk",
      tools: [t.tool],
      maxTurns: 8,
      nudge: checking ? checkerNudge("submit_file_links") : "Please finish by calling submit_file_links with the links you found (an empty list if none).",
      finished: () => t.result() !== null,
      hooks: jobHooks(job),
      signal: job.signal,
    });
    const r = t.result();
    if (!r) throw new Error(checking ? "The AI didn't finish checking the files it linked." : "The AI didn't finish looking for files.");
    return r;
  };

  let checked: { result: RawLink[]; check: CheckRecord };
  try {
    job.status(`Looking for the files of ${pending.length} to-do item${pending.length === 1 ? "" : "s"}…`);
    const first = await find();
    checked = await checkUntilClean(
      first.result,
      async (current, pass, earlier) => {
        job.status(`Checking the files found${pass > 1 ? ` (check ${pass})` : ""}…`);
        return find({ current, earlier });
      },
      sameLinks,
      job.signal,
    );
  } finally {
    removeWorkDir(workDir);
  }
  const found = new Map<string, AiLinkState["links"][string]>();
  for (const l of checked.result) found.set(l.item_id, [...(found.get(l.item_id) ?? []), { docId: l.doc_id, role: l.role, why: l.why.trim().slice(0, 200) }]);

  // Save what was found, and that these items were looked at (as they were then).
  const state = readAiLinks();
  let linked = 0;
  for (const p of pending) {
    state.considered[p.item.id] = p.sig;
    const links = found.get(p.item.id);
    if (links?.length) {
      state.links[p.item.id] = links;
      linked += links.length;
    }
  }
  state.checkedAt = Date.now();
  state.check = checked.check;
  writeAiLinks(state);
  return { items: pending.length, linked };
}

/** A link as the AI submits it. */
interface RawLink {
  item_id: string;
  doc_id: string;
  role: "file" | "solutions";
  why: string;
}

/** The same links: which file goes with which item, and how. */
const sameLinks = (a: RawLink[], b: RawLink[]) => sameEntries(a, b, (l) => [l.item_id, l.doc_id, l.role].join("|"));

export function startFileLinks(): JobInfo {
  return startJob("links", "links", "Finding files for the to-do list", findFileLinks);
}

/** After a sync: look for files, if that's on, there's an API key, and there is anything to look at. */
export function maybeStartFileLinks() {
  if (!getSettings().aiLinkFiles) return;
  if (!aiReady()) return;
  if (pendingLinks().pending.length) startFileLinks();
}
