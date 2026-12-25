// Numbered statements in a document ("Theorem 21.", "Lemma 3.2", a study guide's "**Prop 26**") and the
// references to them ("by Thm 21", "Props 12, 13"), matched by their names and numbers, without AI.
// A reference points to the nearest statement of its name before it: notes refer back to what they've
// stated. A name with no statement before it isn't a reference.

export type Kind = "theorem" | "lemma" | "proposition" | "corollary" | "definition" | "claim" | "remark" | "conjecture" | "fact" | "observation" | "axiom";

/** A statement's name, or a reference to one, at [start, end) of some text. */
export interface Label {
  kind: Kind;
  /** "21", "3.2", "1A", "2′" (letters lower-cased). */
  num: string;
  start: number;
  end: number;
}

const KIND_WORD = String.raw`Theorems?|Thms?|Lemmata|Lemmas?|Lem|Propositions?|Props?|Corollar(?:y|ies)|Cor|Definitions?|Defns?|Defs?|Claims?|Remarks?|Conjectures?|Facts?|Observations?|Axioms?`;
const NUM = String.raw`\d+(?:\.\d+)*(?:[A-Za-z](?![A-Za-z]))?′?`;
const SPACE = String.raw`\.?[  ]?`;

const REF = new RegExp(String.raw`(?<![\p{L}\p{N}_"'“‘])(${KIND_WORD})(?![a-z])${SPACE}(${NUM})(?![\p{L}\p{N}])`, "giu");
/** More numbers for the same name: "Props 12, 13", "Theorems 1 and 2". */
const MORE = new RegExp(String.raw`^(?:\s*,\s*|\s+(?:and|or|&)\s+|\s*\/\s*)(${NUM})(?![\p{L}\p{N}])`, "u");
/** A statement's heading at the start of a line: "Theorem 21. (Lect 10) If…", "Theorem 1 Suppose…", "Lemma 2:". */
const HEADING = new RegExp(String.raw`^\s*(${KIND_WORD})(?![a-z])${SPACE}(${NUM})`, "iu");
/** What may follow a heading's number: a full stop, a colon, a note in parentheses, or a capital ("Theorem 1 Suppose"). Not "Lemma 1 says". */
const AFTER_HEADING = /^(?:\s*[.:(\[]|\s+\p{Lu}|\s*$)/u;
/** The start of something that isn't part of the statement above it. */
const BLOCK = /^(?:(?:Proof|Pf)\b|(?:Solution|Examples?|Exercise|Problem|Question|Answer|Note|Hint|Remarks?|Definition|Theorem|Lemma|Proposition|Corollary|Claim|Conjecture)\s*(?:\d[\d.]*\s*)?[.:(])/;

function kindOf(word: string): Kind {
  const w = word.toLowerCase();
  if (w.startsWith("th")) return "theorem";
  if (w.startsWith("le")) return "lemma";
  if (w.startsWith("pr")) return "proposition";
  if (w.startsWith("cor")) return "corollary";
  if (w.startsWith("def")) return "definition";
  if (w.startsWith("cl")) return "claim";
  if (w.startsWith("re")) return "remark";
  if (w.startsWith("con")) return "conjecture";
  if (w.startsWith("fa")) return "fact";
  if (w.startsWith("ob")) return "observation";
  return "axiom";
}

const numOf = (n: string) => n.toLowerCase();

/** What a label names, so a reference and its statement compare equal: "Thm 21" and "Theorem 21." are "theorem 21". */
export const labelKey = (l: Pick<Label, "kind" | "num">) => `${l.kind} ${l.num}`;

/** The references in `text`: the name and number ("Thm 21"), and each further number ("13" in "Props 12, 13"). */
export function findRefs(text: string): Label[] {
  const out: Label[] = [];
  for (const m of text.matchAll(REF)) {
    const kind = kindOf(m[1]);
    out.push({ kind, num: numOf(m[2]), start: m.index, end: m.index + m[0].length });
    let at = m.index + m[0].length;
    for (let more = MORE.exec(text.slice(at)); more; more = MORE.exec(text.slice(at))) {
      const end = at + more[0].length;
      out.push({ kind, num: numOf(more[1]), start: end - more[1].length, end });
      at = end;
    }
  }
  return out;
}

/** The statement a line of a PDF starts, if it starts one ("Theorem 21. (Lect 10) If…"); its name must be capitalized. */
export function headingAt(line: string): Label | null {
  const m = HEADING.exec(line);
  if (!m || !/^\s*\p{Lu}/u.test(line) || !AFTER_HEADING.test(line.slice(m[0].length))) return null;
  const start = m.index + m[0].length - m[0].trimStart().length;
  return { kind: kindOf(m[1]), num: numOf(m[2]), start, end: m.index + m[0].length };
}

/**
 * The names of a study guide's statement, a block (paragraph or list item) opening with bold text: the
 * names in that text ("**Thm 16 (Bolzano–Weierstrass):**"), and in the parentheses right after it, where
 * a name starts an item of the list, or follows one word ("**Theorem** (Thm 21 on the Prop List; …)",
 * "(Lect18 file, p. 3; Thm 35)", "(AxList Thm 21)"; not "(proved without using Prop 13)"). `lead` is the
 * length of the bold text at the start of `text`.
 */
export function guideStatementLabels(text: string, lead: number): Label[] {
  const refs = findRefs(text);
  const open = /^\s*\(/.exec(text.slice(lead));
  let close = lead;
  if (open) {
    let depth = 0;
    for (let i = lead + open[0].length - 1; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        close = i;
        break;
      }
    }
  }
  const startsItem = (r: Label) => {
    const before = text.slice(lead, r.start);
    const item = before.slice(Math.max(before.lastIndexOf("("), before.lastIndexOf(";"), before.lastIndexOf(",")) + 1).trim();
    return !/\s/.test(item);
  };
  return refs.filter((r) => r.end <= lead || (r.start > lead && r.end <= close && startsItem(r)));
}

/** A statement, at `at` in the document, by its names (their offsets in the document). */
export interface Statement {
  at: number;
  labels: Label[];
}

/**
 * The statement each reference points to (its index in `statements`, which are in document order): the
 * nearest one of its name before it, or null. A statement's own names aren't references.
 */
export function resolveRefs(refs: Label[], statements: Statement[]): Array<number | null> {
  const own = new Set(statements.flatMap((s) => s.labels.map((l) => l.start)));
  const byKey = new Map<string, number[]>();
  statements.forEach((s, i) => {
    for (const key of new Set(s.labels.map(labelKey))) byKey.set(key, [...(byKey.get(key) ?? []), i]);
  });
  return refs.map((r) => {
    if (own.has(r.start)) return null;
    const found = byKey.get(labelKey(r));
    if (!found) return null;
    let before: number | null = null;
    for (const i of found) if (statements[i].at < r.start) before = i;
    return before;
  });
}

/** A document's lines of text (a PDF's), in order: the statements their headings start, and the references in them. */
export function linkLines(lines: string[]) {
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const statements: Array<Statement & { line: number }> = [];
  lines.forEach((line, i) => {
    const h = headingAt(line);
    if (h) statements.push({ line: i, at: starts[i] + h.start, labels: [{ ...h, start: starts[i] + h.start, end: starts[i] + h.end }] });
  });
  const refs = lines.flatMap((line, i) => findRefs(line).map((r) => ({ ...r, line: i, start: starts[i] + r.start, end: starts[i] + r.end })));
  const targets = resolveRefs(refs, statements);
  return {
    statements,
    refs: refs.flatMap((r, i) => (targets[i] === null ? [] : [{ line: r.line, start: r.start - starts[r.line], end: r.end - starts[r.line], statement: targets[i]! }])),
  };
}

// ---------------------------------------------------------------------------------------------- a PDF statement's extent

/** How a run of a PDF's text is set: in an italic text font, an upright one, or a math font. */
export type Style = "italic" | "upright" | "math";

const MATH_FONT = /Math|CMMI|CMSY|CMEX|CMBSY|MSAM|MSBM|EUFM|EUFB|EURM|EURB|EUSM|EUSB|EUEX|RSFS|LASY|WASY|STMARY|ESINT|TXSY|TXEX|TXMI|PXSY|PXEX|PXMI|MTSY|MTEX|MTMI|^Symbol/i;
const ITALIC_FONT = /Ital|Obli|Slant|Kursiv|CMTI|CMSL|CMBXTI|CMBXSL|CMSSI|CMITT|It$|BdIt|BoldIt/;

/** A font's style from its name ("XGKZHC+CMTI10" is italic, "CMMI10" math, "CMR10" upright); undefined when it's unknown. */
export function fontStyle(name: string | undefined): Style | undefined {
  if (!name) return undefined;
  const base = name.replace(/^[A-Z]{6}\+/, "");
  if (MATH_FONT.test(base)) return "math";
  return ITALIC_FONT.test(base) ? "italic" : "upright";
}

/** Words set upright inside math (lim, sup, sin), which don't end an italic statement. */
const OPERATORS = new Set(
  "lim liminf limsup sup inf max min sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan log ln exp det dim ker deg gcd lcm mod arg Re Im Pr id sgn tr rank span diam dist supp Var Cov".split(" "),
);

/** A run of text in a line of a PDF, and its font's style if known. */
export interface Run {
  text: string;
  style?: Style;
}

export interface Row {
  page: number;
  /** Where the row starts, in points from the page's left edge. */
  x: number;
  runs: Run[];
  /** A running head or a page number, which neither ends a statement nor is part of one. */
  margin?: boolean;
}

const rowText = (r: Row) => r.runs.map((run) => run.text).join("");

/** The style of the first word (two letters or more, not an operator name) at or after `from` in the row; undefined if none or unknown. */
function firstWordStyle(row: Row, from = 0): Style | null | undefined {
  let at = 0;
  for (const run of row.runs) {
    const end = at + run.text.length;
    if (end > from && run.style !== "math") {
      for (const w of run.text.slice(Math.max(0, from - at)).matchAll(/[A-Za-z]{2,}/g)) {
        if (run.style === "upright" && OPERATORS.has(w[0])) continue;
        return run.style ?? null;
      }
    }
    at = end;
  }
  return undefined;
}

/** Where a statement's text starts in its heading row: after its name, and a note in parentheses ("(Lect 10)"). */
function bodyStart(text: string): number {
  const h = headingAt(text);
  if (!h) return 0;
  let i = h.end + (/^\s*[.:]?\s*/.exec(text.slice(h.end))?.[0].length ?? 0);
  if (text[i] === "(") {
    let depth = 0;
    for (; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) break;
    }
    i++;
  }
  return i;
}

const MAX_TEXT_ROWS = 12;

/**
 * The rows a PDF's statement spans, from its heading's row `head` (indices into `rows`). It ends before a
 * proof or the next heading, and:
 * - when its text is italic (a LaTeX theorem), before the first row that starts in an upright text font;
 * - otherwise, before a new paragraph: an indented row starting with a capital after a row ending a sentence.
 * It's at most 12 lines of text, and goes on to the next page at most.
 */
export function statementRows(rows: Row[], head: number): number[] {
  const first = rows[head];
  const from = bodyStart(rowText(first));
  let style = firstWordStyle(first, from);
  for (let i = head + 1; style === undefined && i < rows.length && i < head + 4; i++) if (!rows[i].margin) style = firstWordStyle(rows[i]);
  const italic = style === "italic";
  const out = [head];
  let left = first.x;
  let prev = rowText(first).trim();
  let textRows = 1;
  for (let i = head + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row.margin) continue;
    if (row.page > first.page + 1) break;
    const text = rowText(row).trim();
    if (!text) continue;
    if (BLOCK.test(text) || headingAt(text)) break;
    const atMargin = row.x < left + 40;
    if (italic) {
      if (firstWordStyle(row) === "upright") break;
    } else if (atMargin && row.x >= left + 6 && /^[\p{Lu}\d]/u.test(text) && /[.!?]$/.test(prev)) break;
    if (atMargin && /\p{L}/u.test(text) && ++textRows > MAX_TEXT_ROWS) break;
    out.push(i);
    if (atMargin && /^\p{L}/u.test(text)) left = Math.min(left, row.x);
    prev = text;
  }
  return out;
}
