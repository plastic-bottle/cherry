// Study guides: the AI reads the chosen documents (PDFs page by page, slides, pages) through
// Claude Code and writes a guide in Markdown, with math and diagrams, following the user's
// instructions. More than one conversation can hold is read in batches first, each batch's notes
// taken in a conversation of its own; the guide is then written from the notes. It's outlined, then
// written a section at a time, each saved as it comes. Then, in passes until one finds nothing to
// fix, another conversation proofreads it against the same material and fixes it in place, and one
// more checks those fixes. A done guide can be checked again: the same passes, from the guide as it is.
import crypto from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { formatSize } from "../../core/shared/format.ts";
import { AgentStopped, pdfPageRangesWork, runAgent, type AgentHooks, type AgentTool } from "../../core/server/claudeCode.ts";
import { activeJob, getJob, startJob, type Job } from "../../core/server/jobs.ts";
import { emptyStats, type AgentStats } from "../../core/shared/types.ts";
import { BadRequestError } from "../../core/server/http.ts";
import { displayName } from "../../shared/docs.ts";
import { GUIDE_ASKS, type Guide, type GuideInfo, type GuideRecheck, type GuideReview, type GuideProgress, type GuideReviewPass, type GuideStage, type GuideWriting } from "../../shared/types.ts";
import { applyEdits, guideProblems, type GuideEdit } from "./guideCheck.ts";
import { findDoc } from "../library.ts";
import { readGuide, readSnapshots, writeGuide } from "../store.ts";
import { getSettings } from "../settings.ts";
import { agentBase, jobHooks, pdfPages, prepareDocs, readRootsFor, removeWorkDir, workDirFor, type PreparedDoc } from "./agentKit.ts";

const READ_ALL = "First read every document you're given, completely.";
const FROM_NOTES =
  "You're given detailed notes on every document, taken by careful readers with page references: work from them. You can open a document with Read to check a detail, a few pages at a time, but don't read whole documents again; there's too much to hold at once.";

const FORMAT = `Format (Markdown, rendered in the student's app and printed):
- Start with a level-1 heading (the title), then a short overview paragraph. Use ## for main topics and ### below them.
- Math in LaTeX: $...$ inline and $$...$$ on lines of their own for displays (KaTeX renders it, so use standard LaTeX math only, no \\newcommand).
- Diagrams: fenced \`\`\`mermaid blocks (flowchart, sequence, state, class, mindmap or timeline diagrams) for structure and processes. Keep labels short and quote any label with special characters, e.g. A["f(x) = x²"]. For figures Mermaid can't draw (geometry, graphs of functions, vectors), write an inline <svg> element with a viewBox, width at most 640, a white background, text at least 12px, and no scripts or external references.
- Color, where it helps the student tell things apart or follow them: shading the parts of a diagram, marking a theorem's hypotheses and its conclusion, or tracing one case or quantity through a proof or computation. Everything else stays black on white. Use only these colors:
  - for text, lines and outlines: blue #0072B2, vermillion #B8460A, green #007A5A;
  - for filled areas, with dark text on them: light yellow #FFF2B3, light green #CDEBDD, light blue #BBD7F0, light vermillion #F2B898 (they print as different grays, from lightest to darkest).
  Color is never the only cue, since the guide may be printed in black and white: pair it with a label, a line style (dashed, dotted) or words, and say what each color means where you use it. In math: \\textcolor{#0072B2}{...}. In text: <span style="color: #0072B2">...</span>. In Mermaid: classDef or style lines, e.g. classDef hyp fill:#BBD7F0,stroke:#0072B2. In SVG: fill and stroke.
- Tables in Markdown where they help compare things. <details><summary>…</summary>…</details> for answers the student should try first.
- Numbered results: in the student's app, a reference such as "Thm 21" or "Lemma 3.2" opens the nearest statement of that name and number earlier in the guide, matched by text. So state each numbered theorem, lemma, proposition, corollary or definition you refer to before referring to it, keeping the course's numbers, in a paragraph or list item of its own that opens with its name in bold: **Thm 21 (Weierstrass).** … or, for a bold title, with the name in the sources right after it: **Uniform limits are continuous** (Thm 21; Lect10, p. 4). … Put a list or displayed formula that belongs to the statement right after that paragraph, and its proof after them. Refer to it in plain text, not in math, headings or quotes. A number from another document that the guide doesn't state, such as a problem set's own "Theorem 1", goes in quotes, so it isn't linked to the guide's Theorem 1.
- No raw HTML other than <svg>, <details>, <summary>, <br>, <sub>, <sup>, and <span> for color.`;

// The guide is written a section at a time, each saved as it comes, so a pause loses at most one.
const WRITE_STEPS = `Write the guide in steps, each saved as you go:
1. Once you've read the material, plan the guide with outline_study_guide: its title, the overview paragraph under the title, and its main (##) sections in order, each with a line on what it covers.
2. Then write the sections with write_section, one section per call, in the outline's order, each starting with its ## heading line. The guide is complete when the last section is written.`;
const CONTINUE_STEPS = `Another writer outlined this guide and wrote part of it, then was stopped. Its outline and what it wrote are given to you. Write the rest with write_section, one section per call, in the outline's order, each starting with its ## heading line. Keep to the outline, and to the style and notation of what's written, without repeating any of it. The guide is complete when the last section is written.`;

const SYSTEM = `You write study guides for a university student from their course materials.

${READ_ALL} Then write one study guide that covers the material, organized by topic (not document by document), in the order the course builds it up.

Content:
- Explain what the material says, faithfully. Background the material assumes but doesn't explain may be added briefly, marked as such. Never present your own claims as the course's.
- Point to sources in parentheses, e.g. (Lecture 5 slides, p. 12) or (Problem Set 3, Q2), so the student can look things up.
- Define every variable and symbol before you use it: say what it stands for the first time it appears ("let $f_n$ be a sequence of continuous functions on $[a,b]$"), including in each worked example, practice problem and answer.
- If something in the material looks wrong or unclear, say so in a short "Note:" line rather than silently fixing it.
- The student's instructions about emphasis, length and style come first.

${FORMAT}

${WRITE_STEPS}`;

const REVIEW_SYSTEM = `You proofread study guides that were written for a university student from their course materials, before the student studies from them.

${READ_ALL} Then check the guide against the material, all of it, and fix what's wrong:
- Facts, definitions, theorems with their exact conditions, formulas and notation must match the material.
- Work through every worked example, solution and answer yourself, and fix wrong steps and results.
- Source references must name the right document and page.
- Every variable and symbol must be defined before it's used, including in each worked example, practice problem and answer: add the definition where it's missing.
- The student's instructions must be followed: add what they ask for and the guide lacks, briefly.
- Math must typeset in KaTeX and diagrams must parse in Mermaid. You're told what doesn't, and your edits are checked the same way.
- Fix misleading or unclear wording too. Don't rewrite what's right, restyle or reorganize: change as little as each fix needs, in the guide's style.

${FORMAT}

Make fixes with edit_study_guide, several in one call where you can. When you've checked the whole guide, call finish_review with what you fixed.`;

const CHECK_LOOK = "Look in the documents only as far as each check needs: the pages a change cites, a few at a time.";
const CHECK_LOOK_NOTES =
  "Check against the notes on the documents, taken by careful readers with page references; open a document with Read only to check a detail, a few pages at a time.";

const CHECK_SYSTEM = `You check the changes a proofreader made to a study guide, written for a university student from their course materials, before the student studies from it.

You're given the course material, the proofreader's summary of its fixes, and each change it made: the text before and after, and the passage it's in now. Check every change against the material. ${CHECK_LOOK}
- If a change is right, leave it.
- If it made the guide wrong, or no better, put the text from before back with edit_study_guide. If the text was wrong both before and after, correct it.
- Change nothing else in the guide.

${FORMAT}

When you've checked every change, call finish_check with what you put back or corrected, one line each (empty if every change was right).`;

// ---------------------------------------------------------------------------- reading a lot

const NOTES_SYSTEM = `You take study notes on course documents for a university student. Your notes go, with notes on the course's other documents, to someone who will write the student's study guide from them without seeing the documents, so they must carry everything the guide could need.

Read every document (or page range) you're given, completely. Then write the notes: definitions; theorems, lemmas and their exact conditions; the key steps of proofs; worked examples and problems with their solutions; formulas; what each figure or diagram shows, in words; and what the course stresses or warns about. Be complete and faithful rather than brief, keep the course's notation, and write math in LaTeX ($...$, and $$...$$ for displays). After each point give its source, e.g. (Lect10, p. 3) or (Problem Set 7, Q2).

When you're done, submit the notes with submit_notes.`;

/**
 * At most this much to read in one conversation. Past it, Claude Code drops the oldest pages to keep
 * its requests under the API's limit ("[media removed: request limit]"), and an AI that notices
 * reads them again, and again: 24 documents (131 pages) used up a guide's 232 turns that way.
 */
const BATCH_PAGES = 30;
const BATCH_BYTES = 12_000_000;

/**
 * Batches whose notes are taken at the same time. The writer waits for them all, and a batch takes
 * about four minutes: 20 documents came to 17 batches, which took over half an hour two at a time.
 */
const NOTES_AT_ONCE = 4;

export interface ReadPart {
  /** Which document (its index). */
  doc: number;
  /** Its pages to read, when it's read in parts. */
  from?: number;
  to?: number;
  pages: number;
  bytes: number;
}

/**
 * The documents in order, in batches small enough to read in one conversation. `pages`: a PDF's page
 * count when known (a PDF without one is reckoned from its size), 1 for an image, 0 for text, which
 * takes little room. A PDF too long for one batch is read in page ranges, where Claude Code can.
 */
export function readingBatches(docs: Array<{ pdf: boolean; pages: number | null; bytes: number }>, ranges: boolean): ReadPart[][] {
  const parts: ReadPart[] = [];
  docs.forEach((d, i) => {
    if (d.pdf && ranges && d.pages && d.pages > BATCH_PAGES) {
      for (let from = 1; from <= d.pages; from += BATCH_PAGES) {
        const to = Math.min(d.pages, from + BATCH_PAGES - 1);
        parts.push({ doc: i, from, to, pages: to - from + 1, bytes: Math.round((d.bytes * (to - from + 1)) / d.pages) });
      }
    } else parts.push({ doc: i, pages: d.pages ?? (d.pdf ? Math.max(1, Math.round(d.bytes / 150_000)) : 0), bytes: d.bytes });
  });
  const batches: ReadPart[][] = [];
  let batch: ReadPart[] = [];
  let pages = 0;
  let bytes = 0;
  for (const part of parts) {
    if (batch.length && (pages + part.pages > BATCH_PAGES || bytes + part.bytes > BATCH_BYTES)) {
      batches.push(batch);
      batch = [];
      pages = 0;
      bytes = 0;
    }
    batch.push(part);
    pages += part.pages;
    bytes += part.bytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** One batch's notes, from a conversation of its own. */
async function takeNotes(job: Job, hooks: AgentHooks, workDir: string, parts: string[], n: number, of: number): Promise<string> {
  let notes: string | null = null;
  const submit: AgentTool = {
    name: "submit_notes",
    description: "Submit the notes on these documents.",
    input: z.object({ notes: z.string().describe("The notes, in Markdown") }),
    run: async (args) => {
      const text = String(args.notes);
      if (text.trim().length < 100) return { content: "The notes are empty or too short; write them in full and submit them again.", isError: true };
      notes = text;
      return { content: "The notes were saved." };
    },
  };
  try {
    await runAgent({
      ...agentBase(workDir),
      system: NOTES_SYSTEM,
      opening: `Take notes on ${parts.length === 1 ? "this document" : `these ${parts.length} documents`} (part ${n} of ${of} of the material for one study guide):\n\n${parts.join("\n")}`,
      mcpServer: "course_desk",
      tools: [submit],
      readRoots: readRootsFor(workDir),
      maxTurns: 20 + parts.length * 6,
      nudge: "Please finish: write the notes and submit them with submit_notes.",
      finished: () => notes !== null,
      writingStatus: (tool, lines) => (tool === "submit_notes" ? `Taking notes, part ${n} of ${of}… (${lines} lines so far)` : null),
      hooks,
      signal: job.signal,
    });
  } catch (err) {
    if (err instanceof AgentStopped && !err.cancelled) throw new AgentStopped(`While taking notes (part ${n} of ${of}): ${err.message}`);
    throw err;
  }
  return notes!;
}

// ---------------------------------------------------------------------------- proofreading

const UNSAFE = /<script|\son\w+\s*=|javascript:/i;

// ---------------------------------------------------------------------------- writing

/** The guide as written so far: the title, the overview, then the sections. */
export function assembleGuide(w: GuideWriting): string {
  return [`# ${w.title}`, w.overview.trim(), ...w.parts].join("\n\n") + "\n";
}

/**
 * The writer's tools, which keep the guide in `progress.writing`: outlining it (once), then writing its
 * sections in order. `saved` is told after each, to save the guide's progress.
 */
export function writerTools(progress: { writing?: GuideWriting }, saved: () => void) {
  // Sections written: the ## headings so far (a part may hold more than one), at most the outline's.
  const written = () => {
    const w = progress.writing;
    return w ? Math.min(w.outline.length, (w.parts.join("\n\n").match(/^## /gm) ?? []).length) : 0;
  };
  const complete = () => !!progress.writing && written() >= progress.writing.outline.length;
  const next = () => {
    const w = progress.writing!;
    const k = written();
    return k < w.outline.length ? `Next: section ${k + 1} of ${w.outline.length}, "${w.outline[k].heading}".` : "That was the last section: the guide is complete.";
  };
  const outline: AgentTool = {
    name: "outline_study_guide",
    description: "Plan the study guide before writing it: its title, the overview under the title, and its main (##) sections in order.",
    input: z.object({
      title: z.string().describe("The guide's title, e.g. 'Linear Algebra: Eigenvalues and Diagonalization'"),
      overview: z.string().describe("The overview paragraph under the title, in Markdown"),
      sections: z
        .array(
          z.object({
            heading: z.string().describe("The section's heading, without the ##"),
            covers: z.string().describe("What it covers, in a line"),
          }),
        )
        .min(1),
    }),
    run: async (args) => {
      if (progress.writing) return { content: `The guide is already outlined. ${next()}`, isError: true };
      const sections = (args.sections as Array<{ heading: string; covers: string }>).map((s) => ({ heading: s.heading.replace(/^#+\s*/, "").trim(), covers: s.covers.trim() }));
      const overview = String(args.overview);
      if (sections.some((s) => !s.heading)) return { content: "Give every section a heading.", isError: true };
      if (UNSAFE.test(overview)) return { content: "Remove scripts, event handlers and javascript: links, then outline it again.", isError: true };
      progress.writing = { title: String(args.title).trim().slice(0, 200), overview, outline: sections, parts: [] };
      saved();
      return { content: `The outline was saved. Now write the sections with write_section, one per call. ${next()}` };
    },
  };
  const section: AgentTool = {
    name: "write_section",
    description: "Write the next section of the study guide, in the outline's order: its Markdown, starting with its ## heading line. Each section is saved as it comes.",
    input: z.object({ markdown: z.string().describe("The section, starting with its ## heading line") }),
    run: async (args) => {
      if (!progress.writing) return { content: "Outline the guide with outline_study_guide first.", isError: true };
      if (complete()) return { content: "Every section is written: the guide is complete.", isError: true };
      const markdown = String(args.markdown).trim();
      if (!/^## /.test(markdown)) return { content: "Start the section with its ## heading line, then write it again.", isError: true };
      if (markdown.length < 100) return { content: "The section is empty or too short; write it in full.", isError: true };
      if (UNSAFE.test(markdown)) return { content: "Remove scripts, event handlers and javascript: links, then write it again.", isError: true };
      progress.writing.parts.push(markdown);
      saved();
      return { content: `Saved. ${next()}` };
    },
  };
  return { outline, section, written, complete };
}

/** The guide while it's proofread and checked: its text, and the proofreader's edits to it. */
export interface Draft {
  markdown: string;
  /** The proofreader's edits, in the order made. */
  changes: GuideEdit[];
}

const listed = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");

/** The tool that edits the guide in `draft`; `made` hears of each accepted call's edits. */
function editTool(draft: Draft, made: (edits: GuideEdit[]) => void): AgentTool {
  return {
    name: "edit_study_guide",
    description:
      "Change the study guide by replacing text in it. Each `find` is copied exactly from the guide as it stands after the edits before it, and must occur in it once. The edits are made together, or none is.",
    input: z.object({
      edits: z
        .array(
          z.object({
            find: z.string().describe("Text in the guide, exactly, with enough around it to occur once"),
            replace: z.string().describe("What it becomes"),
          }),
        )
        .min(1),
    }),
    run: async (args) => {
      const edits = args.edits as GuideEdit[];
      const result = applyEdits(draft.markdown, edits);
      if ("error" in result) return { content: result.error, isError: true };
      if (UNSAFE.test(result.markdown)) return { content: "No scripts, event handlers or javascript: links. No edits were made.", isError: true };
      draft.markdown = result.markdown;
      made(edits);
      const problems = await guideProblems(draft.markdown);
      return { content: `Made ${edits.length === 1 ? "the edit" : `the ${edits.length} edits`}.${problems.length ? ` Still to fix:\n${listed(problems)}` : ""}` };
    },
  };
}

/** A finishing tool's check: what in the guide still doesn't render, said once (then it may finish anyway). */
function renderGate(draft: Draft): () => Promise<string | null> {
  let warned = false;
  return async () => {
    const problems = await guideProblems(draft.markdown);
    if (!problems.length || warned) return null;
    warned = true;
    return `These still don't render; fix them first:\n${listed(problems)}`;
  };
}

const lines = (list: unknown) =>
  (list as string[])
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 100);

/** What the proofreading conversations of a guide share. */
export interface ReviewRun {
  signal: AbortSignal;
  workDir: string;
  draft: Draft;
  /** The documents (or the notes on them) and the student's instructions. */
  material: string;
  fromNotes: boolean;
  docCount: number;
  /** Told after each edit and each finished step, so where proofreading got to can be saved. */
  saved?: () => void;
}

/** Proofreading passes at most: each is a fresh proofread, then a check of what it changed. */
const MAX_PASSES = 3;

/** A pass's two conversations: the proofread, then the check of its changes. */
export interface ReviewSteps {
  proofread: typeof proofread;
  checkFixes: typeof checkFixes;
}

/**
 * Where proofreading got to: the passes finished, and the pass under way. That pass's edits so far
 * are the draft's changes, and once its proofread has finished, `fixes` is what it fixed.
 */
export interface ReviewState {
  passes: GuideReviewPass[];
  open?: { fixes?: string[] };
}

/**
 * Proofreads the guide until a pass finds nothing to fix, at most MAX_PASSES passes in all. The guide
 * in `run.draft` keeps every change made, even if a pass fails or is cancelled. It goes on from
 * `state` (after a pause), which it keeps up to date: a pass under way is proofread again, keeping
 * its edits for the check, unless its proofread had finished.
 */
export async function proofreadUntilClean(
  run: ReviewRun,
  hooksFor: (pass: number, step: "proofread" | "check") => AgentHooks,
  steps: ReviewSteps = { proofread, checkFixes },
  state: ReviewState = { passes: [] },
): Promise<GuideReview> {
  let capped = false;
  let stopped: string | undefined;
  try {
    for (let n = state.passes.length + 1; n <= MAX_PASSES; n++) {
      if (!state.open) {
        run.draft.changes = [];
        state.open = {};
      }
      const open = state.open;
      if (!open.fixes) {
        const earlier = state.passes.flatMap((p) => [...p.fixes, ...(p.checked?.corrections ?? []).map((c) => `(corrected after checking) ${c}`)]);
        open.fixes = await steps.proofread(run, hooksFor(n, "proofread"), n, earlier);
        run.saved?.();
      }
      const pass: GuideReviewPass = { fixes: open.fixes, edits: run.draft.changes.length };
      if (!pass.edits) {
        // Whatever it says it fixed, it changed nothing.
        state.passes.push({ fixes: [], edits: 0 });
        state.open = undefined;
        break;
      }
      pass.checked = { corrections: await steps.checkFixes(run, hooksFor(n, "check"), n, pass.fixes) };
      state.passes.push(pass);
      state.open = undefined;
      run.saved?.();
      if (n === MAX_PASSES) capped = true;
    }
  } catch (err) {
    stopped = run.signal.aborted ? "you cancelled it" : (err as Error).message;
  }
  return reviewOf(state, run.draft.changes.length, { capped, stopped });
}

/** The review as far as it got: the passes finished, and the one under way with its edits so far. */
export function reviewOf(state: ReviewState, openEdits: number, end: { capped?: boolean; stopped?: string } = {}): GuideReview {
  const passes = [...state.passes];
  if (state.open) passes.push({ fixes: state.open.fixes ?? [], edits: openEdits });
  return { passes, ...(end.capped ? { capped: true } : {}), ...(end.stopped ? { stopped: end.stopped } : {}) };
}

/**
 * Proofreads the guide in a conversation of its own, against the documents (or the notes on them)
 * and the student's instructions, fixing it in place with small edits. What it fixed. From the
 * second pass on, it's told what earlier passes fixed, so it doesn't undo checked fixes.
 */
async function proofread(run: ReviewRun, hooks: AgentHooks, pass: number, earlier: string[]): Promise<string[]> {
  const { signal, workDir, draft, material, fromNotes, docCount } = run;
  let fixes: string[] | null = null;
  const edit = editTool(draft, (edits) => {
    draft.changes.push(...edits);
    run.saved?.();
  });
  const gate = renderGate(draft);
  const finish: AgentTool = {
    name: "finish_review",
    description: "Finish proofreading, once you've checked the whole guide.",
    input: z.object({
      fixes: z
        .array(z.string())
        .describe("What you fixed, one short line each, e.g. \"Theorem 7.3: added that each f_n is continuous (Lect14, p. 2)\". Empty if nothing needed fixing."),
    }),
    run: async (args) => {
      const blocked = await gate();
      if (blocked) return { content: blocked, isError: true };
      fixes = lines(args.fixes);
      return { content: "The review is done." };
    },
  };
  const problems = await guideProblems(draft.markdown);
  const opening = [
    material,
    earlier.length
      ? `<earlier_passes>\nEarlier proofreading already made these fixes, and each was checked against the material. Leave them as they are unless the material clearly shows one is wrong.\n${listed(earlier)}\n</earlier_passes>`
      : "",
    problems.length ? `<does_not_render>\n${listed(problems)}\n</does_not_render>` : "",
    `<study_guide>\n${draft.markdown}\n</study_guide>`,
    "Proofread the study guide above.",
  ]
    .filter(Boolean)
    .join("\n\n");
  hooks.status(`Proofreading the guide against the sources${pass > 1 ? ` (pass ${pass})` : ""}…`);
  await runAgent({
    ...agentBase(workDir),
    system: fromNotes ? REVIEW_SYSTEM.replace(READ_ALL, FROM_NOTES.replace("work from them", "check against them")) : REVIEW_SYSTEM,
    opening,
    mcpServer: "course_desk",
    tools: [edit, finish],
    readRoots: readRootsFor(workDir),
    maxTurns: fromNotes ? 50 : 30 + docCount * 8,
    nudge: "Please finish: make any fixes with edit_study_guide, then call finish_review.",
    finished: () => fixes !== null,
    writingStatus: (tool) => {
      const n = draft.changes.length;
      return tool === "edit_study_guide" ? `Proofreading${pass > 1 ? ` (pass ${pass})` : ""}: fixing the guide (${n} edit${n === 1 ? "" : "s"} so far)…` : null;
    },
    hooks,
    signal,
  });
  return fixes!;
}

/** The paragraph of `md` that `text` is in, when it's there once (and not empty). */
function passageOf(md: string, text: string): string | null {
  if (!text.trim()) return null;
  const at = md.indexOf(text);
  if (at < 0 || md.indexOf(text, at + 1) >= 0) return null;
  const from = md.lastIndexOf("\n\n", at) + 1;
  const to = md.indexOf("\n\n", at + text.length);
  const passage = md.slice(from, to < 0 ? md.length : to).trim();
  return passage.length > 4000 ? null : passage;
}

/**
 * Checks the proofreader's changes, which are new text nothing has checked, against the same
 * material in a conversation of its own; it puts back or corrects any that made the guide wrong.
 * What it changed back or corrected.
 */
export async function checkFixes(run: ReviewRun, hooks: AgentHooks, pass: number, fixes: string[]): Promise<string[]> {
  const { signal, workDir, draft, material, fromNotes, docCount } = run;
  let corrections: string[] | null = null;
  let made = 0;
  const edit = editTool(draft, (edits) => {
    made += edits.length;
    run.saved?.();
  });
  const gate = renderGate(draft);
  const finish: AgentTool = {
    name: "finish_check",
    description: "Finish, once you've checked every change.",
    input: z.object({
      corrections: z
        .array(z.string())
        .describe(
          "Each change you put back or corrected, one short line each, e.g. \"Theorem 7.3: put back 'f_n continuous'; Lect14, p. 2 doesn't require differentiability\". Empty if every change was right.",
        ),
    }),
    run: async (args) => {
      const blocked = await gate();
      if (blocked) return { content: blocked, isError: true };
      corrections = lines(args.corrections);
      return { content: "The check is done." };
    },
  };
  const changes = draft.changes.map((c, i) => {
    const now = passageOf(draft.markdown, c.replace);
    return [
      `<change n="${i + 1}">`,
      `<before>\n${c.find}\n</before>`,
      `<after>\n${c.replace || "(deleted)"}\n</after>`,
      now && now !== c.replace.trim() ? `<in_the_guide_now>\n${now}\n</in_the_guide_now>` : "",
      "</change>",
    ]
      .filter(Boolean)
      .join("\n");
  });
  const opening = [
    material,
    fixes.length ? `<proofreader_summary>\n${listed(fixes)}\n</proofreader_summary>` : "",
    `<changes>\n${changes.join("\n")}\n</changes>`,
    `Check ${changes.length === 1 ? "the change" : `each of the ${changes.length} changes`} above.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  hooks.status(`Checking the proofreader's fixes against the sources${pass > 1 ? ` (pass ${pass})` : ""}…`);
  await runAgent({
    ...agentBase(workDir),
    system: CHECK_SYSTEM.replace(CHECK_LOOK, fromNotes ? CHECK_LOOK_NOTES : CHECK_LOOK),
    opening,
    mcpServer: "course_desk",
    tools: [edit, finish],
    readRoots: readRootsFor(workDir),
    maxTurns: Math.min(80, (fromNotes ? 20 : 15 + docCount * 4) + changes.length * 3),
    nudge: "Please finish: put back or correct any wrong change with edit_study_guide, then call finish_check.",
    finished: () => corrections !== null,
    writingStatus: (tool) => (tool === "edit_study_guide" ? `Checking the fixes: correcting the guide (${made} edit${made === 1 ? "" : "s"} so far)…` : null),
    hooks,
    signal,
  });
  return corrections!;
}

/** `run` on each item, `at` at a time, with the results in the items' order. */
async function inTurns<T, R>(items: T[], at: number, run: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(at, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await run(items[i], i);
      }
    }),
  );
  return out;
}

const sumStats = (list: AgentStats[]): AgentStats =>
  list.reduce(
    (a, s) => ({
      apiCalls: a.apiCalls + s.apiCalls,
      inputTokens: a.inputTokens + s.inputTokens,
      outputTokens: a.outputTokens + s.outputTokens,
      cacheReadTokens: a.cacheReadTokens + s.cacheReadTokens,
      cacheWriteTokens: a.cacheWriteTokens + s.cacheWriteTokens,
      durationMs: a.durationMs + s.durationMs,
      writingMs: (a.writingMs ?? 0) + (s.writingMs ?? 0),
      costUsd: a.costUsd === undefined && s.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (s.costUsd ?? 0),
    }),
    emptyStats(),
  );

const fileSize = (f: string) => {
  try {
    return fs.statSync(f).size;
  } catch {
    return 0;
  }
};

export interface GuideRequest {
  docIds: string[];
  instructions: string;
  asks: string[];
  title?: string;
}

/** Starts writing a study guide; returns it (state "running") with its job. */
export function startGuide(r: GuideRequest): GuideInfo {
  const ids = [...new Set(r.docIds)].slice(0, 60);
  if (!ids.length) throw new BadRequestError("Choose at least one document.");
  const settings = getSettings();
  const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString("hex")}`;
  const prepared = prepareGuideDocs(id, ids.map((d) => ({ id: d })));

  const asks = GUIDE_ASKS.filter((a) => r.asks.includes(a.id)).map((a) => a.text);
  const instructions = [...asks, r.instructions.trim()].filter(Boolean).join("\n");
  const courseIds = [...new Set(prepared.docs.map((d) => d.doc.courseId))];
  return runGuide(
    {
      id,
      title: r.title?.trim() || `Study guide: ${courseIds.map(courseName).join(", ")}`,
      createdAt: Date.now(),
      courseIds,
      docs: prepared.docs.map((d) => ({ id: d.doc.id, name: d.doc.name })),
      state: "running",
      model: settings.model,
      instructions,
      markdown: "",
    },
    prepared,
  );
}

/** Goes on writing a guide that was paused, or that failed partway, from where it got to. */
export function resumeGuide(id: string): GuideInfo {
  const guide = readGuide(id);
  if (guide.state !== "paused" && guide.state !== "failed") throw new BadRequestError("Only a paused guide, or one that failed, can go on.");
  return runGuide({ ...guide, state: "running", error: undefined }, prepareGuideDocs(id, guide.docs));
}

/**
 * Checks a done guide again against its sources, with the same proofreading passes as when it was
 * written, from the guide as it is now. It can be paused and stopped as those can; an archived guide
 * stays archived. The documents that can't be read now are left out of the check, and said.
 */
export function recheckGuide(id: string, steps: ReviewSteps = { proofread, checkFixes }): GuideInfo {
  const guide = readGuide(id);
  if (guide.state !== "done" || !guide.markdown.trim()) throw new BadRequestError("Only a finished guide can be checked again.");
  return runGuide({ ...guide, state: "running", draft: true, progress: { notes: [] }, recheck: { at: Date.now() } }, prepareGuideDocs(id, guide.docs), steps);
}

/** A check of a done guide that's under way (running or paused). */
const recheckUnderWay = (g: Guide): GuideRecheck | undefined => (g.recheck && !g.recheck.review ? g.recheck : undefined);

/** Guides being paused: their job stops, keeping what it finished. */
const pausing = new Set<string>();

/** Pauses a guide being written. Its conversations stop now; what they finished is kept. */
export function pauseGuide(id: string): boolean {
  const info = activeJob(`guide:${id}`);
  const job = info ? getJob(info.id) : undefined;
  if (!job || job.state !== "running") return false;
  pausing.add(id);
  job.abort.abort();
  job.status("Pausing…");
  return true;
}

/** Ends a paused guide's proofreading where it got to: the guide is done as it is. */
export function finishGuide(id: string) {
  const g = readGuide(id);
  if (g.state !== "paused" || !g.draft) throw new BadRequestError("Only a written guide that's paused can be finished as it is.");
  const p = g.progress;
  const review = reviewOf({ passes: p?.passes ?? [], ...(p?.open ? { open: { fixes: p.open.fixes } } : {}) }, p?.open?.changes.length ?? 0, { stopped: "you stopped it" });
  const again = recheckUnderWay(g);
  writeGuide({ ...g, state: "done", draft: undefined, progress: undefined, ...(again ? { recheck: { ...again, review } } : { review }) });
}

/** Archives a done guide (out of the library's main list, kept whole), or brings one back. */
export function archiveGuide(id: string, archived: boolean) {
  const g = readGuide(id);
  if (!!g.archived === archived) return;
  if (archived && g.state !== "done") throw new BadRequestError("Only a finished guide can be archived.");
  writeGuide({ ...g, archived: archived || undefined });
}

const courseName = (cid: number) => readSnapshots([cid])[0]?.course.name ?? "";

const inLibrary = (docId: string) => {
  try {
    findDoc(docId);
    return true;
  } catch {
    return false;
  }
};

/**
 * A guide's documents, made readable in its working folder, and why each that can't be read can't.
 * One gone from the library is said by the name the guide knows it by, when given.
 */
function prepareGuideDocs(id: string, list: Array<{ id: string; name?: string }>) {
  const workDir = workDirFor(`guide-${id}`);
  const docs: PreparedDoc[] = [];
  const problems: string[] = [];
  for (const d of list) {
    const one = prepareDocs([d.id], workDir);
    docs.push(...one.docs);
    if (!one.docs.length) problems.push(d.name && !inLibrary(d.id) ? `${d.name} is no longer in the library.` : one.problems.join(" "));
  }
  if (!docs.length) throw new BadRequestError(problems.join(" ") || "None of the chosen documents can be read.");
  return { workDir, docs, problems };
}

/**
 * Writes `guide` in a job, going on from its progress: notes already taken and a guide already
 * written are kept, and proofreading goes on from where it got to. What's finished is saved as it
 * comes, so a pause, a failure or the app closing loses only the conversations under way.
 */
function runGuide(guide: Guide, { workDir, docs, problems }: ReturnType<typeof prepareGuideDocs>, steps: ReviewSteps = { proofread, checkFixes }): GuideInfo {
  const id = guide.id;
  const instructions = guide.instructions;
  const progress: GuideProgress = guide.progress ?? { notes: [] };
  // Checking a done guide again: its figures and review are its own, apart from the writing's.
  const again = recheckUnderWay(guide);
  const before = { stats: (again ?? guide).stats, stages: (again ?? guide).stages ?? [] };
  // The guide on disk, with what's finished; one deleted meanwhile stays deleted.
  const save = (patch: Partial<Guide> = {}) => {
    let g: Guide;
    try {
      g = readGuide(id);
    } catch {
      return;
    }
    writeGuide({ ...g, progress, ...patch });
  };

  const job = startJob("guide", `guide:${id}`, guide.title, async (job) => {
    const label = (d: PreparedDoc) => `${displayName(d.doc)}${d.doc.titles.length ? ` (file ${d.doc.name})` : ""}`;
    const where = (d: PreparedDoc) => [courseName(d.doc.courseId), ...d.doc.places].filter(Boolean).join("; ");
    const list = docs.map((d, i) => `${i + 1}. ${label(d)} — ${d.form}, ${formatSize(d.doc.size)}; ${where(d)}\n   ${d.file}`).join("\n");
    const batches = readingBatches(
      docs.map((d) => ({
        pdf: d.doc.type === "pdf",
        pages: d.doc.type === "pdf" ? pdfPages(d.file) : d.doc.type === "image" ? 1 : 0,
        bytes: d.doc.type === "pdf" || d.doc.type === "image" ? fileSize(d.file) : 0,
      })),
      pdfPageRangesWork(),
    );
    // The job's figures add up every conversation's, including those running at the same time.
    const base = jobHooks(job);
    const runStats = new Map<number, AgentStats>();
    const hooksFor = (n: number): AgentHooks => ({ ...base, stats: (st) => (runStats.set(n, st), base.stats(sumStats([...runStats.values()]))) });
    // Each stage, timed from its start to its end, with the figures of its conversations (by number) added up.
    const started = Date.now();
    const stages: GuideStage[] = [];
    const timed = async <T>(step: GuideStage["step"], pass: number | undefined, conversations: number[], run: () => Promise<T>): Promise<T> => {
      const from = Date.now();
      let finished = false;
      try {
        const out = await run();
        finished = true;
        return out;
      } finally {
        const st = sumStats(conversations.flatMap((n) => runStats.get(n) ?? []));
        stages.push({
          step,
          ...(pass ? { pass } : {}),
          conversations: conversations.length,
          ms: Date.now() - from,
          busyMs: st.durationMs,
          writingMs: st.writingMs ?? 0,
          outputTokens: st.outputTokens,
          ...(finished ? {} : { cut: true }),
        });
      }
    };
    // This run's figures added to earlier runs' (before a pause): tokens, time from start to end (not
    // counting the pause, nor twice for conversations taking notes at the same time), and stages.
    const sofar = () => ({
      stats: { ...sumStats([...(before.stats ? [before.stats] : []), ...runStats.values()]), durationMs: (before.stats?.durationMs ?? 0) + Date.now() - started },
      stages: [...before.stages, ...stages],
    });
    // Those figures, with the review once it ends; a check of a done guide keeps them in its own
    // record, with the documents it couldn't read.
    const outcome = (review?: GuideReview): Partial<Guide> => {
      const figures = { ...sofar(), ...(review ? { review } : {}) };
      return again ? { recheck: { at: again.at, ...figures, ...(problems.length ? { unread: problems } : {}) } } : figures;
    };
    const reviewer = (pass: number, step: "proofread" | "check") => batches.length + 2 * pass - (step === "proofread" ? 1 : 0);
    try {
      // Too much to read in one conversation: notes on each batch first, each in a conversation of its
      // own. Notes taken before a pause are kept, by the batch they cover.
      const headings = batches.map(
        (batch) => `### Notes on ${batch.map((part) => `${displayName(docs[part.doc].doc)}${part.from ? ` (pp. ${part.from}–${part.to})` : ""}`).join(", ")}`,
      );
      const taken = new Map(progress.notes.filter((n) => headings.includes(n.heading)).map((n) => [n.heading, n.text]));
      progress.notes = [...taken].map(([heading, text]) => ({ heading, text }));
      progress.batches = batches.length;
      let notes: string[] | null = null;
      if (batches.length > 1) {
        const left = batches.map((_, n) => n).filter((n) => !taken.has(headings[n]));
        let done = batches.length - left.length;
        job.progress(done, batches.length, "Taking notes on the documents");
        if (left.length) {
          await timed("notes", undefined, left, () =>
            inTurns(left, NOTES_AT_ONCE, async (n) => {
              const parts = batches[n].map((part) => {
                const d = docs[part.doc];
                const range = part.from ? `; read pages ${part.from}–${part.to} only` : "";
                return `- ${label(d)} — ${d.form}${range}; ${where(d)}\n  ${d.file}`;
              });
              const note = await takeNotes(job, hooksFor(n), workDir, parts, n + 1, batches.length);
              taken.set(headings[n], note);
              progress.notes.push({ heading: headings[n], text: note });
              save();
              job.progress(++done, batches.length, "Taking notes on the documents");
            }),
          );
        }
        notes = headings.map((h) => `${h}\n\n${taken.get(h)}`);
      }

      const documents = `${docs.length} document${docs.length === 1 ? "" : "s"}:\n\n${list}`;
      const notesPart = notes ? `## Notes on the documents\n\n${notes.join("\n\n")}` : "";
      const instructionsPart = instructions ? `The student's instructions:\n${instructions}` : "The student gave no particular instructions.";

      // The guide as written: from before a pause, or written now, a section at a time. A writer stopped
      // partway leaves its outline and sections, and a new one writes the rest.
      let markdown = guide.draft ? guide.markdown : "";
      if (!markdown.trim()) {
        const writer = writerTools(progress, () => {
          save();
          if (progress.writing) job.progress(writer.written(), progress.writing.outline.length, "Writing the study guide");
        });
        if (!writer.complete()) {
          const w = progress.writing;
          const k = writer.written();
          const continuing = w
            ? [
                `<outline>\nTitle: ${w.title}\n${w.outline.map((s, i) => `${i + 1}. ${s.heading}: ${s.covers}${i < k ? " (written)" : ""}`).join("\n")}\n</outline>`,
                `<written_so_far>\n${assembleGuide(w)}</written_so_far>`,
                `Write the rest of the guide, starting with section ${k + 1}, "${w.outline[k].heading}".`,
              ].join("\n\n")
            : "";
          const opening = [
            `Write a study guide from these ${documents}`,
            problems.length ? `(Some chosen documents can't be read: ${problems.join(" ")})` : "",
            notesPart,
            instructionsPart,
            continuing,
          ]
            .filter(Boolean)
            .join("\n\n");
          const system = notes ? SYSTEM.replace(READ_ALL, FROM_NOTES) : SYSTEM;
          if (w) job.progress(k, w.outline.length, "Writing the study guide");
          await timed("write", undefined, [batches.length], () =>
            runAgent({
              ...agentBase(workDir),
              system: w ? system.replace(WRITE_STEPS, CONTINUE_STEPS) : system,
              opening,
              mcpServer: "course_desk",
              tools: w ? [writer.section] : [writer.outline, writer.section],
              readRoots: readRootsFor(workDir),
              // A turn for each section on top of the reading.
              maxTurns: (notes ? 60 : 40 + docs.length * 8) + 40,
              nudge: w
                ? "Please finish: write each remaining section with write_section."
                : "Please finish: outline the guide with outline_study_guide if you haven't, then write each remaining section with write_section.",
              finished: writer.complete,
              writingStatus: (tool, lines) =>
                tool === "write_section"
                  ? `Writing the study guide: section ${writer.written() + 1} of ${progress.writing?.outline.length ?? "?"}… (${lines} lines so far)`
                  : tool === "outline_study_guide"
                    ? "Outlining the study guide…"
                    : null,
              hooks: hooksFor(batches.length),
              signal: job.signal,
            }),
          );
        }
        const done = progress.writing!;
        markdown = assembleGuide(done);
        progress.writing = undefined;
        // To read while it's proofread; the app shows it when told.
        save({ title: done.title || guide.title, markdown, draft: true });
        job.emit({ type: "partial", at: Date.now() });
      }

      // Proofread until a pass finds nothing to fix, each pass checked in a conversation of its own. The
      // guide keeps every change, whatever happens to the passes, and is saved with each.
      const draft: Draft = { markdown, changes: progress.open?.changes ?? [] };
      const state: ReviewState = { passes: progress.passes ?? [], ...(progress.open ? { open: { fixes: progress.open.fixes } } : {}) };
      const saveReview = () => {
        progress.passes = state.passes;
        progress.open = state.open ? { changes: draft.changes, ...(state.open.fixes ? { fixes: state.open.fixes } : {}) } : undefined;
        save({ markdown: draft.markdown });
      };
      // Checking a done guide again, some of its documents may be gone: what it took from them stays.
      const unreadPart =
        again && problems.length
          ? `It was also written from these, which can't be read now: leave what it takes from them as it is, unless the material above shows it's wrong.\n${listed(problems)}`
          : "";
      const material = [`The guide was written from these ${documents}`, unreadPart, notesPart, instructionsPart].filter(Boolean).join("\n\n");
      const review = await proofreadUntilClean(
        { signal: job.signal, workDir, draft, material, fromNotes: notes !== null, docCount: docs.length, saved: saveReview },
        (pass, step) => hooksFor(reviewer(pass, step)),
        {
          proofread: (r, h, n, earlier) => timed("proofread", n, [reviewer(n, "proofread")], () => steps.proofread(r, h, n, earlier)),
          checkFixes: (r, h, n, fixes) => timed("check", n, [reviewer(n, "check")], () => steps.checkFixes(r, h, n, fixes)),
        },
        state,
      );
      // Paused partway (not just as it finished): it goes on from here.
      if (pausing.has(id) && review.stopped) {
        saveReview();
        save({ state: "paused", ...outcome(), jobId: undefined });
        return { guideId: id, paused: true };
      }
      save({ state: "done", markdown: draft.markdown, draft: undefined, ...outcome(review), progress: undefined, jobId: undefined });
      return { guideId: id, ...(again ? { rechecked: true } : {}) };
    } catch (err) {
      if (pausing.has(id)) {
        save({ state: "paused", ...outcome(), jobId: undefined });
        return { guideId: id, paused: true };
      }
      const cancelled = err instanceof AgentStopped ? err.cancelled : job.signal.aborted;
      // A check of a done guide that couldn't go on (taking notes) leaves it done as it was, and says why.
      if (again) {
        save({ state: "done", draft: undefined, ...outcome({ passes: [], stopped: cancelled ? "you cancelled it" : (err as Error).message }), progress: undefined, jobId: undefined });
        return { guideId: id, rechecked: true };
      }
      // A failed guide keeps what it finished, to go on from; a cancelled one doesn't.
      save({
        state: cancelled ? "cancelled" : "failed",
        error: cancelled ? undefined : (err as Error).message,
        ...sofar(),
        ...(cancelled ? { progress: undefined } : {}),
        jobId: undefined,
      });
      throw err;
    } finally {
      pausing.delete(id);
      removeWorkDir(workDir);
    }
  });

  const running: Guide = { ...guide, progress, jobId: job.id };
  writeGuide(running);
  const { markdown: _m, instructions: _i, progress: _p, ...info } = running;
  return info;
}

/** Guides left "running" by a server that stopped mid-run are paused: they go on from where they got to. */
export function markInterruptedGuides(list: GuideInfo[]) {
  for (const g of list) if (g.state === "running") writeGuide({ ...readGuide(g.id), state: "paused", jobId: undefined });
}
