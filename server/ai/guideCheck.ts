// Checking a study guide the way the app will show it: math KaTeX can't typeset, Mermaid diagrams
// that don't parse, and folded answers or figures left open (which swallow the rest of the guide).
// And the proofreader's edits to it.
import katex from "katex";
import { parseGuide } from "../../shared/guideMarkdown.ts";

type Mermaid = (typeof import("mermaid"))["default"];
let mermaidReady: Promise<Mermaid> | null = null;

/**
 * Mermaid, for parsing only. It sanitizes labels with DOMPurify, which needs a browser and in Node
 * leaves out its functions: they're filled in to do nothing, since nothing parsed here is shown.
 */
function loadMermaid(): Promise<Mermaid> {
  mermaidReady ??= (async () => {
    const purify = (await import("dompurify")).default as unknown as Record<string, unknown>;
    if (typeof purify.sanitize !== "function") {
      Object.assign(purify, { sanitize: (s: string) => s, addHook() {}, removeHook() {}, removeHooks() {}, removeAllHooks() {} });
    }
    return (await import("mermaid")).default;
  })();
  return mermaidReady;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const firstLines = (s: string, n: number) => s.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, n).join(" / ");

/** What in the guide won't show as meant, one line each for the AI to fix; none when all is well. */
export async function guideProblems(md: string): Promise<string[]> {
  const { html, maths, diagrams } = parseGuide(md);
  const problems: string[] = [];
  for (const { tex, display } of maths) {
    try {
      katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: "ignore", trust: false });
    } catch (err) {
      const d = display ? "$$" : "$";
      problems.push(`Math ${d}${clip(tex, 160)}${d} doesn't typeset: ${(err as Error).message.replace(/^KaTeX parse error:\s*/, "")}`);
    }
  }
  if (diagrams.length) {
    const mermaid = await loadMermaid();
    for (const src of diagrams) {
      try {
        await mermaid.parse(src);
      } catch (err) {
        // Mermaid's message: where, the line, a caret under it (meaningless on one line), what it expected.
        const message = String((err as Error).message ?? err).replace(/^\s*-*\^\s*$/m, "");
        problems.push(`The Mermaid diagram "${clip(firstLines(src, 2), 80)}" can't be drawn: ${clip(firstLines(message, 3), 300)}`);
      }
    }
  }
  // Counted in the HTML, so tags inside code blocks don't count.
  for (const tag of ["details", "summary", "svg"]) {
    const open = html.match(new RegExp(`<${tag}[\\s>]`, "gi"))?.length ?? 0;
    const close = html.match(new RegExp(`</${tag}>`, "gi"))?.length ?? 0;
    if (open !== close) problems.push(`There are ${open} <${tag}> tags but ${close} </${tag}>: every <${tag}> must be closed.`);
  }
  return problems;
}

export interface GuideEdit {
  find: string;
  replace: string;
}

/**
 * The guide with `edits` made in order, each `find` matching exactly once in the text as it stands
 * then; or, if any can't be made, why (and none is made).
 */
export function applyEdits(md: string, edits: GuideEdit[]): { markdown: string } | { error: string } {
  let text = md;
  for (const [i, { find, replace }] of edits.entries()) {
    const which = edits.length > 1 ? `Edit ${i + 1}: ` : "";
    if (!find) return { error: `${which}the text to find is empty. No edits were made.` };
    const at = text.indexOf(find);
    if (at < 0) return { error: `${which}the text to find isn't in the guide (copy it exactly, with its line breaks and spaces). No edits were made.` };
    if (text.indexOf(find, at + 1) >= 0) return { error: `${which}the text to find occurs more than once; include more of the text around it. No edits were made.` };
    text = text.slice(0, at) + replace + text.slice(at + find.length);
  }
  return { markdown: text };
}
