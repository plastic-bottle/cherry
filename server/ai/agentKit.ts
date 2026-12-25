// What the app's AI runs have in common: the Claude Code settings, and preparing documents for the
// AI to read (PDFs, images and text files directly; Office files and pages as extracted text).
import fs from "node:fs";
import path from "node:path";
import { safeName } from "../canvas/names.ts";
import { docText, findDoc } from "../library.ts";
import { APP_ID, SCRATCH_DIR } from "../paths.ts";
import { anthropicKey, getSettings, syncDir } from "../settings.ts";
import type { Doc } from "../../shared/types.ts";
import type { AgentHooks } from "../../core/server/claudeCode.ts";
import type { Job } from "../../core/server/jobs.ts";

export const agentBase = (workDir: string) => {
  const s = getSettings();
  return { appId: APP_ID, apiKey: anthropicKey(s), workDir, configDir: workDirFor("claude-code"), model: s.model, effort: s.effort };
};

export const workDirFor = (name: string) => path.join(SCRATCH_DIR, name);

/**
 * Removes a run's working folder, best effort: on Windows it can't be removed while the Claude Code
 * process that ran in it is still exiting, so this retries for a while and never throws.
 */
export function removeWorkDir(dir: string, attempt = 0) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    if (attempt < 5) setTimeout(() => removeWorkDir(dir, attempt + 1), 2000 * (attempt + 1)).unref();
  }
}

/** Removes working folders left behind by runs from before the app (re)started. */
export function cleanScratch() {
  try {
    for (const e of fs.readdirSync(SCRATCH_DIR, { withFileTypes: true })) {
      if (e.isDirectory() && /^(guide|exams|links|web|instructions)-/.test(e.name)) removeWorkDir(path.join(SCRATCH_DIR, e.name));
    }
  } catch {
    // No scratch folder yet.
  }
}

export function jobHooks(job: Job): AgentHooks {
  return {
    status: (m) => job.status(m),
    note: (t) => job.note(t),
    stats: (stats) => job.emit({ type: "stats", at: Date.now(), stats }),
  };
}

/** Roughly how many pages a PDF has (counts its page objects). */
export function pdfPages(abs: string): number | null {
  try {
    const s = fs.readFileSync(abs, "latin1");
    const n = s.match(/\/Type\s*\/Page(?![a-z])/g)?.length ?? 0;
    return n || null;
  } catch {
    return null;
  }
}

export interface PreparedDoc {
  doc: Doc;
  /** The file the AI reads. */
  file: string;
  /** "PDF, 24 pages", "slides as text"… */
  form: string;
}

/** Makes each document readable by the AI: its own file, or its text written into `workDir`. */
export function prepareDocs(ids: string[], workDir: string): { docs: PreparedDoc[]; problems: string[] } {
  fs.mkdirSync(workDir, { recursive: true });
  const docs: PreparedDoc[] = [];
  const problems: string[] = [];
  for (const id of ids) {
    try {
      const { doc, abs } = findDoc(id);
      if (doc.kind === "file" && !abs) {
        problems.push(`${doc.name} isn't synced${doc.skipped ? ` (${doc.skipped.toLowerCase()})` : ""}.`);
        continue;
      }
      if (doc.type === "pdf") docs.push({ doc, file: abs!, form: `PDF${pdfPages(abs!) ? `, ${pdfPages(abs!)} pages` : ""}` });
      else if (doc.type === "image") docs.push({ doc, file: abs!, form: "image" });
      else if (doc.type === "text") docs.push({ doc, file: abs!, form: "text file" });
      else if (doc.type === "office" || doc.type === "html") {
        const out = path.join(workDir, `${safeName(doc.name, 70)} (${doc.id.replace(/[^\w-]/g, "_").slice(0, 30)}).txt`);
        fs.writeFileSync(out, docText(id));
        docs.push({ doc, file: out, form: doc.type === "office" ? (/\.pptx$/i.test(doc.name) ? "slides, as text" : "Word document, as text") : "course page, as text" });
      } else problems.push(`${doc.name} is a ${doc.type} file, which the AI can't read.`);
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  return { docs, problems };
}

export const readRootsFor = (workDir: string) => [syncDir(), workDir];
