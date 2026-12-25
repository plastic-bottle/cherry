// Which course files go with which assignment, for the to-do list. Canvas only connects them when the
// assignment's description links the file; many professors instead put the file next to the
// assignment in a module ("Week 9: Problem Set #6, 1_001_Problem_Set_6__F26_.pdf"), or just name it
// alike ("Homework 6" and pset6.pdf). These rules find those:
//
// - same kind and number ("Problem Set #6" and "…Problem_Set_6…", "Homework 6" and "pset6"), the
//   file being the right kind of material (a problem set's file isn't lecture slides), stronger when
//   both are in the same module; or
// - in the same module, with most of the assignment's name in the file's name.
//
// A file that matches several assignments ("Problem Set #6" and "Online Problem Set #6") goes with
// the one whose name it matches best. Answer keys are linked as solutions.
import type { CourseSnapshot } from "./canvas.ts";
import { docKind, isSolutions, itemRef, wordOverlap, type DocKind } from "./docKinds.ts";
import { linkedFileIds } from "./html.ts";

export interface FileLink {
  docId: string;
  role: "file" | "solutions";
  /** canvas: linked in the description; match: found by these rules; ai: found by the AI; you: linked by the user. */
  by: "canvas" | "match" | "ai" | "you";
  why: string;
}

/** The kinds of material that can be an assignment's file, by the kind of assignment. */
const FITS: Record<string, DocKind[]> = {
  pset: ["pset", "solutions", "other"],
  writing: ["pset", "solutions", "other", "reading"],
  project: ["pset", "solutions", "other"],
  lab: ["pset", "solutions", "other"],
  exam: ["exam", "solutions", "other"],
  quiz: ["exam", "solutions", "other"],
  lecture: ["lecture", "other"],
  recitation: ["recitation", "solutions", "other"],
};

/** The titles modules give each file (often not its file name). */
export function moduleTitles(s: CourseSnapshot): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const m of s.modules) {
    for (const it of m.items ?? []) {
      if (it.type !== "File" || !it.content_id) continue;
      const list = out.get(it.content_id) ?? [];
      if (!list.includes(it.title)) list.push(it.title);
      out.set(it.content_id, list);
    }
  }
  return out;
}

/** For each assignment id, the files that go with it. */
export function linkFiles(s: CourseSnapshot): Map<number, FileLink[]> {
  const titles = moduleTitles(s);
  const modulesOf = (type: string, id: number) =>
    new Set(s.modules.filter((m) => (m.items ?? []).some((it) => it.type === type && it.content_id === id)).map((m) => m.name));

  const files = Object.values(s.files).map((f) => {
    const names = [f.name, ...(titles.get(f.id) ?? [])];
    return {
      id: f.id,
      names,
      ref: names.map(itemRef).find((r) => r !== null) ?? null,
      kind: docKind(names, [...f.places, f.folder ?? ""]),
      solutions: names.some(isSolutions),
      modules: modulesOf("File", f.id),
    };
  });

  // Every plausible (assignment, file) pair, with how well they match.
  const pairs: Array<{ aid: number; fid: number; score: number; link: FileLink }> = [];
  const result = new Map<number, FileLink[]>();
  for (const a of s.assignments) {
    const described = new Set(linkedFileIds(a.description).filter((id) => s.files[id]));
    result.set(
      a.id,
      [...described].map((id) => ({
        docId: `f${id}`,
        role: [s.files[id].name, ...(titles.get(id) ?? [])].some(isSolutions) ? "solutions" : "file",
        by: "canvas",
        why: "Linked in the assignment's description",
      })),
    );
    const ref = itemRef(a.name);
    const aModules = modulesOf("Assignment", a.id);
    for (const f of files) {
      if (described.has(f.id)) continue;
      const shared = [...f.modules].find((m) => aModules.has(m));
      const overlap = Math.max(...f.names.map((n) => wordOverlap(a.name, n)));
      const role = f.solutions ? "solutions" : "file";
      let score = 0;
      let why = "";
      if (ref && f.ref && ref.kind === f.ref.kind && ref.n === f.ref.n && (FITS[ref.kind] ?? []).includes(f.kind)) {
        score = 3 + (shared ? 1 : 0) + overlap;
        why = shared ? `Next to the assignment in the “${shared}” module, with the same name and number` : "Named like the assignment, with the same number";
      } else if (shared && overlap >= 0.75 && !(ref && f.ref && (ref.kind !== f.ref.kind || ref.n !== f.ref.n))) {
        score = 2 + overlap;
        why = `Next to the assignment in the “${shared}” module, with a similar name`;
      }
      if (score) pairs.push({ aid: a.id, fid: f.id, score, link: { docId: `f${f.id}`, role, by: "match", why: role === "solutions" ? `The answer key. ${why}` : why } });
    }
  }

  // Each file goes with the assignment(s) it matches best.
  const best = new Map<number, number>();
  for (const p of pairs) best.set(p.fid, Math.max(best.get(p.fid) ?? 0, p.score));
  for (const p of pairs) if (p.score >= best.get(p.fid)! - 1e-9) result.get(p.aid)!.push(p.link);
  // The assignment's own file first, then solutions.
  for (const list of result.values()) list.sort((x, y) => Number(x.role === "solutions") - Number(y.role === "solutions"));
  return result;
}
