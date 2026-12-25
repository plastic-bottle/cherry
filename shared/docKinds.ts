// What kind of course material a document is (lecture slides, a problem set, its solutions, exam
// review…), and what assignment-like thing a name refers to ("Problem Set #6" → problem set 6).
// Rules on names: the file's own name, the titles modules give it (often more telling: Canvas may
// call "PHIL Intro to Ethics V2.pptx" "Lecture Slides Sep 14"), then its module or folder.

export type DocKind = "lecture" | "pset" | "solutions" | "exam" | "recitation" | "reading" | "info" | "other";

export const DOC_KINDS: Array<{ id: DocKind; label: string }> = [
  { id: "lecture", label: "Lectures" },
  { id: "pset", label: "Problem sets" },
  { id: "solutions", label: "Solutions" },
  { id: "exam", label: "Exams & review" },
  { id: "recitation", label: "Recitations" },
  { id: "reading", label: "Readings" },
  { id: "info", label: "Course info" },
  { id: "other", label: "Other" },
];

/** "1_001_Problem_Set_1__F26_KEY.pdf" → "1 001 problem set 1 f26 key". */
export function normalizeName(s: string): string {
  return s
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    // "pset3", "hw06", "exam2" → "pset 3", "hw 06", "exam 2".
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/[_\-–—.,:;()[\]{}#"'’!?/\\|+&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const RULES: Array<[DocKind, RegExp]> = [
  ["info", /\b(syllabus|course (info|information|policies|policy|logistics|schedule|calendar|overview)|policies|guidelines|logistics)\b/],
  ["solutions", /\b(solutions?|soln?s?|sol|key|answer key|answers?|worked solutions?)\b/],
  ["exam", /\b(exams?|midterms?|finals?|quiz(zes)?|tests?|prelims?|review|study guide|practice (problems|questions|exam|midterm|final)|formula sheet|crib sheet|equation sheet|cheat sheet)\b/],
  ["pset", /\b(problem sets?|psets?|p sets?|ps ?\d+|homeworks?|hw ?\d*|assignments?|worksheets?|exercises?|writing assignments?|projects?|labs? ?\d+)\b/],
  ["recitation", /\b(recitations?|rec ?\d+|sections?|tutorials?|ta notes|discussion)\b/],
  ["lecture", /\b(lectures?|lec ?\d*|slides?|scaffolds?|class notes|lecture notes|notes|handouts?|l ?\d+)\b/],
  ["reading", /\b(readings?|chapters?|ch ?\d+|excerpts?|articles?|papers?|et al|textbook|book)\b/],
];

const ruleKind = (text: string): DocKind | null => RULES.find(([, re]) => re.test(text))?.[0] ?? null;

/**
 * The kind of a document from its names (file name, module titles), then, if those don't say, from
 * where it is (module, folder). Slides files (.pptx) are lectures unless their names say otherwise.
 */
export function docKind(names: string[], where: string[] = []): DocKind {
  for (const n of names) {
    const k = ruleKind(normalizeName(n));
    if (k) return k;
  }
  if (names.some((n) => /\.(pptx?|key)$/i.test(n))) return "lecture";
  for (const w of where) {
    const k = ruleKind(normalizeName(w));
    if (k && k !== "info") return k;
  }
  return "other";
}

// ---------------------------------------------------------------------------- "Problem Set #6" → pset 6

/** Groups of words that name the same kind of assignment. */
const ITEM_KINDS: Array<[string, RegExp]> = [
  // Before "pset", so "Writing Assignment 1" isn't read as "assignment 1".
  ["writing", /\b(writing assignments?|essays?|papers?|response papers?)\b/],
  ["pset", /\b(problem sets?|psets?|p sets?|ps|homeworks?|hw|assignments?|worksheets?|exercises?)\b/],
  ["exam", /\b(exams?|midterms?|prelims?)\b/],
  ["quiz", /\b(quiz(zes)?)\b/],
  ["lab", /\b(labs?)\b/],
  ["project", /\b(projects?)\b/],
  ["lecture", /\b(lectures?|lec|l)\b/],
  ["recitation", /\b(recitations?|rec)\b/],
];

const ORDINALS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]* \d{1,2}\b/g;

/** What numbered item a name refers to: "Problem Set #6" → { kind: "pset", n: 6 }; null if none. */
export function itemRef(name: string): { kind: string; n: number } | null {
  // Dates ("Sep 14") and years aren't item numbers; "pset6" and "hw06" are.
  const text = normalizeName(name)
    .replace(MONTH, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/\b(ps|pset|hw|lec|rec|l)(\d+)\b/g, "$1 $2")
    .replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/g, (w) => String(ORDINALS[w]));
  for (const [kind, re] of ITEM_KINDS) {
    const m = new RegExp(`${re.source}\\s*(?:no\\s*|number\\s*)?(\\d{1,3})\\b`).exec(text);
    if (m) return { kind, n: Number(m[m.length - 1]) };
    // "First Writing Assignment" → the number comes first.
    const before = new RegExp(`\\b(\\d{1,2})\\s+${re.source}`).exec(text);
    if (before) return { kind, n: Number(before[1]) };
  }
  return null;
}

/** Whether a name is of solutions (a key, answers). */
export const isSolutions = (name: string) => RULES[1][1].test(normalizeName(name));

const STOP = new Set(["the", "a", "an", "of", "for", "and", "to", "in", "on", "pdf", "docx", "pptx", "real", "final", "version", "v1", "v2", "new", "updated"]);

/** The words of a name that tell it apart (no course numbers, terms, filler). */
// Matching files to assignments compares every pair's names, so each name's words are kept.
const wordsCache = new Map<string, ReadonlySet<string>>();

export function nameWords(name: string): ReadonlySet<string> {
  let words = wordsCache.get(name);
  if (!words) {
    words = new Set(
      normalizeName(name)
        .split(" ")
        .filter((w) => w && !STOP.has(w) && !/^[fs]\d{2}$/.test(w) && !/^(fall|spring|summer|winter)$/.test(w)),
    );
    if (wordsCache.size > 20_000) wordsCache.clear();
    wordsCache.set(name, words);
  }
  return words;
}

/** How much of `a`'s words `b` has (0–1). */
export function wordOverlap(a: string, b: string): number {
  const wa = nameWords(a);
  const wb = nameWords(b);
  if (!wa.size) return 0;
  let n = 0;
  for (const w of wa) if (wb.has(w)) n++;
  return n / wa.size;
}
