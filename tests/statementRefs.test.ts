// References to numbered statements ("by Thm 21"): finding them, finding the statement each names, and
// where a statement printed in a PDF ends. Text as pdf.js and the study guides give it, from 18.100B.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findRefs, fontStyle, guideStatementLabels, labelKey, linkLines, resolveRefs, statementRows, type Row, type Statement } from "../core/shared/statementRefs.ts";

test("references are found by name and number, and only a capitalized one at a line's start is a heading", () => {
  const cases: Array<[string, string[]]> = [
    ["By Theorem 1, we know that", ["theorem 1"]],
    ["(AxList Prop 6, Prop 12)", ["proposition 6", "proposition 12"]],
    ["| Prop 12, 13 | bounded partial sums", ["proposition 12", "proposition 13"]],
    ["Theorems 2 and 3 (Lebesgue), and Lemma 1A, Thm 2′ and Defn. 3.2", ["theorem 2", "theorem 3", "lemma 1a", "theorem 2′", "definition 3.2"]],
    ['It calls the statement "Theorem 1" on the problem page and \'Theorem 2\' on the next', []],
    ["Section 3.4, Problem 4, Q6, Lect 10, Subtheorem 3", []],
  ];
  for (const [text, keys] of cases) assert.deepEqual(findRefs(text).map(labelKey), keys, text);

  const { statements } = linkLines([
    "Theorem 21. (Lect 10) If fn are continuous and fn → f uniformly, then f is continuous.",
    "Theorem 1 Suppose that f : [a, b] → R is a continuous function and that",
    "Lemma 1 says that there is some ε > 0",
    "We proved Theorem 1 in class, except for one important lemma",
    "Proposition 3, applied twice",
  ]);
  assert.deepEqual(statements.map((s) => s.line), [0, 1]);
});

test("a PDF's reference opens the nearest statement of its name before it; one with none before stays plain", () => {
  const lines = [
    "Theorem 1. If |x| < 1, then", // 0
    "We proved Theorem 1 in class, except for one important lemma which you will prove on pset 4", // 1
    "Proposition 2. If an ≥ 0 ∀n, and there is a B ∈ R so that for all N ∈ N,", // 2
    "Proposition 3. (Limits, addition, and multiplication. Reading 2) If xn → ℓ and yn → m, then", // 3
    "Remark 4. Proposition 3 generalizes to limits of functions.", // 4
    "Applying Proposition 2, we see that", // 5
    "This problem is testing part of the proof of Theorem 35 from the list, so you may not use Theorem", // 6
    "Lemma 1. If f : R → R is differentiable at a point x0 and f ′(x0) > 0, then", // 7
    "Attempted Proof. Apply Lemma 1 with x0 = a, there is some ε > 0", // 8
    "Lemma 1. (A second one, in the next solution.) If f is continuous", // 9
    "We choose ε sufficiently small and then apply Lemma 1 to each xn.", // 10
  ];
  const { statements, refs } = linkLines(lines);
  const links = refs.map((r) => `${lines[r.line].slice(r.start, r.end)}@${r.line} → ${statements[r.statement].line}`);
  assert.deepEqual(links, ["Theorem 1@1 → 0", "Proposition 3@4 → 3", "Proposition 2@5 → 2", "Lemma 1@8 → 7", "Lemma 1@10 → 9"]);
});

/** A guide as the app reads it: blocks, the bold text a block opens with written **so**. */
function linkGuide(blocks: string[]) {
  const statements: Array<Statement & { block: number }> = [];
  const refs: Array<ReturnType<typeof findRefs>[number] & { block: number; text: string }> = [];
  let at = 0;
  blocks.forEach((b, block) => {
    const lead = /^\*\*(.+?)\*\*/.exec(b);
    const text = lead ? lead[1] + b.slice(lead[0].length) : b;
    const labels = lead ? guideStatementLabels(text, lead[1].length) : [];
    if (labels.length) statements.push({ block, at, labels: labels.map((l) => ({ ...l, start: l.start + at, end: l.end + at })) });
    for (const r of findRefs(text)) refs.push({ ...r, block, text: text.slice(r.start, r.end), start: r.start + at, end: r.end + at });
    at += text.length + 1;
  });
  const targets = resolveRefs(refs, statements);
  return refs.flatMap((r, i) => (targets[i] === null ? [] : [`${r.text}@${r.block} → ${statements[targets[i]!].block}`]));
}

test("a study guide's references open its statements, named in bold or in the sources after it", () => {
  const links = linkGuide([
    "**Thm 11 (Prop List):** a Cauchy sequence in R converges.", // 0
    "**Theorem** (Thm 21 on the Prop List; proved in Midterm 2 Practice, Q4). Let f_n be continuous with f_n → f uniformly. Then f is continuous.", // 1
    "This theorem is what makes C^0 complete (Thm 31; see Section 6).", // 2: Thm 31 is only stated later
    "If the convergence were uniform, Thm 21 would make the limit continuous.", // 3
    "**Why absolute convergence implies convergence** (Practice Final, Q5, proved without using Prop 13).", // 4: not Prop 13's statement
    "**Heine's theorem** (Thm 27). If f is continuous on [a,b], then f is uniformly continuous.", // 5
    "**Corollary 28.** Continuous on [a,b] implies uniformly continuous (Heine, Thm 27, Section 3.4).", // 6
    "Practice Final Q5 forbids Prop 13 and Q7 forbids Thm 35.", // 7
    "**Thm 31:** C^0([a,b]) is (Cauchy) complete. The study guide links this to Thm 21.", // 8
    "**Theorem (Arzelà–Ascoli)** (Lect18 file, p. 3; Thm 35).", // 9
    "We will prove Lemma 2.", // 10: the lecture's Lemma 2, which the guide never states
    "**Lemma 2** (Lect21 file, p. 4). Let f be C^1.", // 11
    "Lemma 2 bounds each of the n components; prove part of Arzelà–Ascoli without quoting Thm 35.", // 12
  ]);
  assert.deepEqual(links, ["Thm 21@3 → 1", "Thm 27@6 → 5", "Thm 21@8 → 1", "Lemma 2@12 → 11", "Thm 35@12 → 9"]);
});

/** A row of Reading 4 or pset 3's solutions, as pdf.js gives it: runs of text and their fonts. */
const row = (x: number, ...runs: Array<[string, string]>): Row => ({ page: 1, x, runs: runs.map(([text, font]) => ({ text, style: fontStyle(font) })) });

test("a PDF statement runs to its italic text's end, or to the next paragraph when it's upright", () => {
  const reading4: Row[] = [
    row(73, ["Theorem 1.", "CMBX10"], [" If ", "CMTI10"], ["|x| < 1", "CMSY10"], [", then", "CMTI10"]), // 0
    row(253, ["∞∑", "CMEX10"], ["n=0", "CMMI7"], ["x", "CMMI10"], ["n = 1/(1 − x).", "CMR10"]), // 1
    row(85, ["We proved Theorem 1 in class, except for one important lemma", "PBDQKT+CMR10"]), // 2
    row(73, ["Proposition 4.", "CMBX10"], [" Suppose that ", "CMTI10"], ["C ∈ R, 0 < α < 1", "CMMI10"], [", and that for all k,", "CMTI10"]), // 3
    row(256, ["|aN+k| ≤ Cα", "CMSY10"], ["k.", "CMMI10"]), // 4: displayed, then "Then", italic, at the paragraph indent
    row(85, ["Then ", "XGKZHC+CMTI10"], ["∑∞ n=1 an", "CMEX10"], [" converges.", "CMTI10"]), // 5
    row(73, ["Proof.", "CMTI10"], [" Let S = ", "CMR10"]), // 6
  ];
  assert.deepEqual(statementRows(reading4, 0), [0, 1]);
  assert.deepEqual(statementRows(reading4, 3), [3, 4, 5]);

  // The prop list's Theorem 21: its note in parentheses is skipped, "lim" in math is upright, and the
  // page's running head neither ends it nor is part of it.
  const list: Row[] = [
    row(73, ["Theorem 21.", "CMBX10"], [" (Lect 10)", "CMR10"], [" If ", "CMTI10"], ["fn", "CMMI10"], [" are continuous and", "CMTI10"]),
    { ...row(183, ["LIST OF AXIOMS AND PROPOSITIONS FROM 18.100B 3", "CMR7"]), margin: true },
    row(73, ["lim", "CMR10"], ["n→∞ fn = f", "CMMI10"], [" uniformly, then f is continuous.", "Times-Italic"]),
    row(73, ["Proposition 22.", "CMBX10"], [" (Lect 11) A set S is open", "CMTI10"]),
  ];
  assert.deepEqual(statementRows(list, 0), [0, 2]);

  // Pset 3's solutions set their Lemma upright: it ends where the next, indented, paragraph starts.
  const pset3: Row[] = [
    row(85, ["Lemma 1.", "CMBX10"], [" If f : R → R is differentiable at a point x0 and f ′(x0) > 0, then ∃ ε > 0 so that if", "CMR10"]),
    row(73, ["x0 < x ≤ x0 + ε, then f (x) > f (x0).", "CMR10"]),
    row(85, ["6. Evaluate the following proof. Either conclude that the proof is correct or point out an issue", "CMR10"]),
  ];
  assert.deepEqual(statementRows(pset3, 0), [0, 1]);
});
