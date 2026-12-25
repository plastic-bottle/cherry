// What the app keeps on disk besides settings: each course as last synced, the last sync's report,
// the user's changes to the to-do list, exam dates the AI found, and study guides.
import fs from "node:fs";
import path from "node:path";
import { NotFoundError } from "../core/server/http.ts";
import { readJson, writeJson } from "../core/server/jsonStore.ts";
import type { CheckRecord } from "../shared/aiCheck.ts";
import type { CourseSnapshot } from "../shared/canvas.ts";
import type { AiLinkState, CustomItem, ExamProposal, Guide, GuideInfo, SyncReport, TodoOverride } from "../shared/types.ts";
import { COURSES_DIR, GUIDES_DIR, STATE_DIR } from "./paths.ts";

// ---------------------------------------------------------------------------- courses

const snapshotFile = (id: number) => path.join(COURSES_DIR, `${id}.json`);

export function readSnapshot(id: number): CourseSnapshot | null {
  return readJson<CourseSnapshot | null>(snapshotFile(id), null);
}

export function writeSnapshot(s: CourseSnapshot) {
  writeJson(snapshotFile(s.course.id), s);
}

/** The synced courses, in the order of `ids` when given (the courses chosen in Settings). */
export function readSnapshots(ids?: number[] | null): CourseSnapshot[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(COURSES_DIR).filter((f) => /^\d+\.json$/.test(f));
  } catch {
    return [];
  }
  const all = files.map((f) => readSnapshot(Number(f.slice(0, -5)))).filter((s): s is CourseSnapshot => s !== null);
  if (!ids) return all.sort((a, b) => (a.course.course_code || a.course.name).localeCompare(b.course.course_code || b.course.name, undefined, { numeric: true }));
  return ids.map((id) => all.find((s) => s.course.id === id)).filter((s): s is CourseSnapshot => !!s);
}

// ---------------------------------------------------------------------------- sync report

const SYNC_FILE = path.join(STATE_DIR, "last-sync.json");
export const readLastSync = () => readJson<SyncReport | null>(SYNC_FILE, null);
export const writeLastSync = (r: SyncReport) => writeJson(SYNC_FILE, r);

// ---------------------------------------------------------------------------- to-do changes

interface TodoState {
  overrides: Record<string, TodoOverride>;
  custom: CustomItem[];
}

const TODO_FILE = path.join(STATE_DIR, "todo.json");
export const readTodoState = () => readJson<TodoState>(TODO_FILE, { overrides: {}, custom: [] });
export const writeTodoState = (s: TodoState) => writeJson(TODO_FILE, s);

interface ExamState {
  proposals: ExamProposal[];
  checkedAt: number | null;
  /** How checking the last search's dates went. */
  check?: CheckRecord;
}

const EXAMS_FILE = path.join(STATE_DIR, "exams.json");
export const readExamState = () => readJson<ExamState>(EXAMS_FILE, { proposals: [], checkedAt: null });
export const writeExamState = (s: ExamState) => writeJson(EXAMS_FILE, s);

const AI_LINKS_FILE = path.join(STATE_DIR, "ai-links.json");
export const readAiLinks = () => readJson<AiLinkState>(AI_LINKS_FILE, { links: {}, considered: {}, checkedAt: null });
export const writeAiLinks = (s: AiLinkState) => writeJson(AI_LINKS_FILE, s);

// ---------------------------------------------------------------------------- study guides

const guideFile = (id: string) => {
  if (!/^[a-z0-9-]+$/i.test(id)) throw new NotFoundError("No such study guide");
  return path.join(GUIDES_DIR, `${id}.json`);
};

export function readGuide(id: string): Guide {
  const g = readJson<Guide | null>(guideFile(id), null);
  if (!g) throw new NotFoundError("No such study guide");
  return g;
}

export function writeGuide(g: Guide) {
  writeJson(guideFile(g.id), g);
}

export function deleteGuide(id: string) {
  fs.rmSync(guideFile(id), { force: true });
}

export function listGuides(): GuideInfo[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(GUIDES_DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: GuideInfo[] = [];
  for (const f of files) {
    const g = readJson<Guide | null>(path.join(GUIDES_DIR, f), null);
    if (!g) continue;
    const { markdown: _m, instructions: _i, progress: _p, ...info } = g;
    out.push(info);
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
