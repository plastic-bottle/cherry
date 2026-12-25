// How a study guide's documents are split into batches small enough to read in one conversation, how
// the guide is written a section at a time, and how a written guide is checked and fixed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleGuide, proofreadUntilClean, readingBatches, writerTools, type ReviewRun, type ReviewState } from "../server/ai/guide.ts";
import type { GuideWriting } from "../shared/types.ts";
import { applyEdits, guideProblems } from "../server/ai/guideCheck.ts";

const MB = 1_000_000;
const pdf = (pages: number | null, mb: number) => ({ pdf: true, pages, bytes: Math.round(mb * MB) });

test("a study guide's documents, in batches one conversation can hold", () => {
  // 18.100B's midterm material: four problem sets, eight scanned lecture notes, a 20-page review,
  // solutions (some PDFs' page counts can't be read) and a page, as text.
  const midterm = [
    ...Array.from({ length: 4 }, () => pdf(null, 0.1)),
    ...[8, 8, 11, 6, 7, 9, 7, 8].map((p) => pdf(p, 2.2)),
    pdf(20, 0.2),
    pdf(4, 0.1),
    pdf(null, 0.1),
    { pdf: false, pages: 0, bytes: 0 },
  ];
  const batches = readingBatches(midterm, true);
  assert.ok(batches.length > 1, "too much for one conversation");
  for (const b of batches) {
    assert.ok(b.reduce((s, p) => s + p.pages, 0) <= 30, "at most 30 pages a batch");
    assert.ok(b.reduce((s, p) => s + p.bytes, 0) <= 12 * MB, "at most 12 MB a batch");
  }
  assert.deepEqual(batches.flat().map((p) => p.doc), midterm.map((_, i) => i), "every document once, in order");

  // A few documents that fit: read together, as before.
  assert.equal(readingBatches([pdf(8, 2.2), pdf(11, 3.1), pdf(2, 0.1), pdf(null, 0.1)], true).length, 1);

  // A long PDF is read in page ranges, each in its own batch; where ranges can't be read, it stays whole.
  const book = [pdf(70, 6), pdf(2, 0.1)];
  assert.deepEqual(
    readingBatches(book, true).map((b) => b.map((p) => [p.doc, p.from, p.to])),
    [[[0, 1, 30]], [[0, 31, 60]], [[0, 61, 70], [1, undefined, undefined]]],
  );
  assert.deepEqual(readingBatches(book, false).map((b) => b.map((p) => p.doc)), [[0], [1]]);
});

test("what in a guide won't render is found, as the app reads the guide", async () => {
  const fine = String.raw`# Uniform convergence

$f_n \to f$ uniformly when $$\sup_x |f_n(x) - f(x)| \to 0.$$

$$
\begin{aligned} |f(x) - f(y)| &\le 3\varepsilon \end{aligned}
$$

` + "```mermaid\nflowchart TD\n  A[\"f(x) = x²\"] --> B{Continuous?}\n```\n\n" + String.raw`<details><summary>Check yourself</summary>

It costs $5 and $6, not math. And in code: ` + "`<details>` and `$\\frac{1}{$`" + `.

</details>
`;
  assert.deepEqual(await guideProblems(fine), []);

  const broken = String.raw`# Broken

Inline $\frac{1}{$ and a display:

$$\begin{aligned} x \end{align}$$

` + "```mermaid\nflowchart TD\n  A[f(x)] --> B\n```\n\n" + `<details><summary>Answer</summary>

Never closed.
`;
  const problems = await guideProblems(broken);
  assert.equal(problems.length, 4, problems.join("\n"));
  for (const [i, piece] of [String.raw`\frac{1}{`, "aligned", "A[f(x)]", "<details>"].entries()) assert.ok(problems[i].includes(piece), `${piece} in: ${problems[i]}`);
});

test("the proofreader's edits: each matches exactly once, and all are made or none", () => {
  const md = "Let $f$ be continuous. Then $f$ is bounded on $[a, b]$.";
  assert.deepEqual(
    applyEdits(md, [
      { find: "continuous.", replace: "continuous on $[a, b]$." },
      { find: "on $[a, b]$. Then", replace: "on $[a, b]$, so" }, // text the first edit made
    ]),
    { markdown: "Let $f$ be continuous on $[a, b]$, so $f$ is bounded on $[a, b]$." },
  );
  for (const edits of [
    [{ find: "uniformly", replace: "x" }], // not there
    [{ find: "$f$", replace: "$g$" }], // twice
    [{ find: "", replace: "x" }],
    [
      { find: "Let", replace: "Suppose" },
      { find: "Let", replace: "x" }, // gone after the first edit, so neither is made
    ],
  ])
    assert.ok("error" in applyEdits(md, edits), JSON.stringify(edits));
});

test("proofreading repeats until a pass changes nothing, at most three passes, and keeps every change", async () => {
  const hooks = { status() {}, note() {}, stats() {} };
  // Each proofreading pass makes the edits scripted for it; the check after a pass may correct one.
  const run = async (editsPerPass: number[], corrections: string[][] = [], failCheckAt = 0) => {
    const r: ReviewRun = { signal: new AbortController().signal, workDir: "", draft: { markdown: "v0", changes: [] }, material: "", fromNotes: false, docCount: 1 };
    const seen: string[][] = [];
    const review = await proofreadUntilClean(r, () => hooks, {
      proofread: async (run, _h, pass, earlier) => {
        seen.push(earlier);
        for (let i = 0; i < (editsPerPass[pass - 1] ?? 0); i++) run.draft.changes.push({ find: run.draft.markdown, replace: (run.draft.markdown += `+${pass}.${i}`) });
        return run.draft.changes.map((_, i) => `pass ${pass} fix ${i}`);
      },
      checkFixes: async (_run, _h, pass) => {
        if (pass === failCheckAt) throw new Error("usage limit");
        return corrections[pass - 1] ?? [];
      },
    });
    return { review, markdown: r.draft.markdown, seen };
  };

  // Clean at once: one pass, nothing to check.
  assert.deepEqual((await run([0])).review, { passes: [{ fixes: [], edits: 0 }] });

  // Fixes, then a clean pass that is told what was fixed and corrected before.
  let out = await run([2, 0], [["put back fix 1"]]);
  assert.equal(out.review.passes.length, 2);
  assert.deepEqual(out.review.passes[0].checked, { corrections: ["put back fix 1"] });
  assert.deepEqual(out.review.passes[1], { fixes: [], edits: 0 });
  assert.ok(!out.review.capped && !out.review.stopped);
  assert.deepEqual(out.seen[1], ["pass 1 fix 0", "pass 1 fix 1", "(corrected after checking) put back fix 1"]);

  // Never clean: three passes, each checked, then it says so.
  out = await run([1, 1, 1, 1]);
  assert.equal(out.review.passes.length, 3);
  assert.ok(out.review.capped && out.review.passes.every((p) => p.checked));
  assert.equal(out.markdown, "v0+1.0+2.0+3.0");

  // A check that fails stops the passes with its reason, and the changes made stay in the guide.
  out = await run([1, 1], [], 2);
  assert.equal(out.review.stopped, "usage limit");
  assert.equal(out.review.passes.length, 2);
  assert.equal(out.markdown, "v0+1.0+2.0");
});

test("proofreading stopped partway goes on from where it got to, keeping the edits made for the check", async () => {
  const hooks = { status() {}, note() {}, stats() {} };
  const r: ReviewRun = { signal: new AbortController().signal, workDir: "", draft: { markdown: "v0", changes: [] }, material: "", fromNotes: false, docCount: 1 };
  const calls: string[] = [];
  const checked: number[] = [];
  // Proofreads make the edits scripted for their pass; `stopAt` stops a step partway, as a pause does.
  const steps = (edits: Record<number, number>, stopAt?: string) => ({
    proofread: async (run: ReviewRun, _h: unknown, pass: number) => {
      calls.push(`proofread ${pass}`);
      for (let i = 0; i < (edits[pass] ?? 0); i++) {
        run.draft.changes.push({ find: run.draft.markdown, replace: (run.draft.markdown += `+${pass}.${i}`) });
        if (stopAt === `proofread ${pass}`) throw new Error("paused");
      }
      return run.draft.changes.length ? [`pass ${pass} fixes`] : [];
    },
    checkFixes: async (run: ReviewRun, _h: unknown, pass: number) => {
      calls.push(`check ${pass}`);
      if (stopAt === `check ${pass}`) throw new Error("paused");
      checked.push(run.draft.changes.length);
      return [];
    },
  });

  // Stopped while pass 1's edits were being checked: the pass is open, its proofread done.
  const state: ReviewState = { passes: [] };
  let review = await proofreadUntilClean(r, () => hooks, steps({ 1: 2 }, "check 1"), state);
  assert.equal(review.stopped, "paused");
  assert.deepEqual(review.passes, [{ fixes: ["pass 1 fixes"], edits: 2 }]);
  assert.deepEqual(state, { passes: [], open: { fixes: ["pass 1 fixes"] } });

  // Going on checks pass 1's edits without proofreading it again, then pass 2 stops partway, after one of
  // its three edits.
  calls.length = 0;
  review = await proofreadUntilClean(r, () => hooks, steps({ 2: 3 }, "proofread 2"), state);
  assert.deepEqual(calls, ["check 1", "proofread 2"]);
  assert.equal(state.passes.length, 1);
  assert.deepEqual(state.open, {});
  assert.equal(r.draft.changes.length, 1);

  // Going on proofreads pass 2 again; its check covers the edit from before the stop as well as the new.
  calls.length = 0;
  checked.length = 0;
  review = await proofreadUntilClean(r, () => hooks, steps({ 2: 1 }), state);
  assert.deepEqual(calls, ["proofread 2", "check 2", "proofread 3"]);
  assert.deepEqual(checked, [2]);
  assert.equal(review.passes.length, 3);
  assert.ok(!review.stopped && !state.open);
  assert.equal(r.draft.markdown, "v0+1.0+1.1+2.0+2.0");
});

test("the writer outlines the guide, then writes it a section at a time, and a new writer goes on where one stopped", async () => {
  const progress: { writing?: GuideWriting } = {};
  let saves = 0;
  const call = (tools: ReturnType<typeof writerTools>, tool: "outline" | "section", args: Record<string, unknown>) => tools[tool].run(args);
  const section = (heading: string) => `## ${heading}\n\n${"Some explanation of it. ".repeat(6)}`;

  let w = writerTools(progress, () => saves++);
  assert.ok((await call(w, "section", { markdown: section("A") })).isError, "a section before the outline");
  await call(w, "outline", { title: "T", overview: "What it covers.", sections: ["## A", "B", "C", "D"].map((heading) => ({ heading, covers: "x" })) });
  assert.deepEqual(progress.writing!.outline.map((s) => s.heading), ["A", "B", "C", "D"]);
  assert.ok((await call(w, "outline", { title: "T2", overview: "", sections: [{ heading: "Z", covers: "" }] })).isError, "outlined once");
  assert.ok((await call(w, "section", { markdown: "A without its heading line, long enough to count as a section otherwise." })).isError);
  await call(w, "section", { markdown: section("A") });
  assert.equal(saves, 2);

  // Stopped here; a new writer goes on, and a part with two sections counts both.
  w = writerTools(progress, () => saves++);
  assert.equal(w.written(), 1);
  await call(w, "section", { markdown: `${section("B")}\n\n### A subsection\n\nMore.\n\n${section("C")}` });
  assert.equal(w.written(), 3);
  assert.ok(!w.complete());
  await call(w, "section", { markdown: section("D") });
  assert.ok(w.complete());
  assert.ok((await call(w, "section", { markdown: section("E") })).isError, "nothing after the last section");

  const md = assembleGuide(progress.writing!);
  assert.ok(md.startsWith("# T\n\nWhat it covers.\n\n## A\n"));
  assert.deepEqual(md.match(/^## .*/gm), ["## A", "## B", "## C", "## D"]);
});
