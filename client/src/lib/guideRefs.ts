// References in a study guide ("by Thm 21") to its own statements: paragraphs and list items opening
// with a bold name ("**Theorem** (Thm 21 on the Prop List; …)", "- **Prop 6 (monotone convergence):**").
// Matched by core/shared/statementRefs.ts, without AI. Headings, math, code and diagrams aren't searched:
// a heading names the statement under it.
import { findRefs, guideStatementLabels, resolveRefs, type Label, type Statement } from "../../../core/shared/statementRefs.ts";

const SKIP = ".katex, code, pre, .mermaid-block, svg, h1, h2, h3, h4, h5, h6";

/** The text nodes searched, in order, with where each starts in the guide's text. */
function textNodes(root: HTMLElement): Array<{ node: Text; at: number }> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const out: Array<{ node: Text; at: number }> = [];
  let at = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    out.push({ node: n as Text, at });
    at += (n as Text).data.length;
  }
  return out;
}

/** The bold text a block opens with, if it opens with some. */
function leadOf(el: Element): Element | null {
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) continue;
    return n instanceof HTMLElement && (n.localName === "strong" || n.localName === "b") ? n : null;
  }
  return null;
}

/**
 * Marks the references in a rendered guide (`root`) that name one of its statements before them, as
 * buttons with `data-stmt`: an index into the statements returned.
 */
export function linkGuideRefs(root: HTMLElement): HTMLElement[] {
  const nodes = textNodes(root);
  const startOf = new Map(nodes.map((n) => [n.node, n.at]));
  const blocks: HTMLElement[] = [];
  const statements: Statement[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("p, li")) {
    const lead = leadOf(el);
    const own = lead && textNodes(el);
    const at = own?.length && startOf.get(own[0].node);
    if (!lead || !own?.length || at === undefined) continue;
    const text = own.map((n) => n.node.data).join("");
    const labels = guideStatementLabels(text, textNodes(lead as HTMLElement).reduce((n, t) => n + t.node.data.length, 0));
    if (!labels.length) continue;
    blocks.push(el);
    statements.push({ at, labels: labels.map((l) => ({ ...l, start: l.start + at, end: l.end + at })) });
  }
  const refs: Array<Label & { node: Text; local: number }> = nodes.flatMap(({ node, at }) => findRefs(node.data).map((r) => ({ ...r, node, local: r.start, start: r.start + at, end: r.end + at })));
  const targets = resolveRefs(refs, statements);
  // Last first, so splitting a text node leaves the offsets of the references before it in place.
  for (let i = refs.length - 1; i >= 0; i--) {
    if (targets[i] === null) continue;
    const r = refs[i];
    r.node.splitText(r.local + (r.end - r.start));
    const word = r.node.splitText(r.local);
    const button = document.createElement("span");
    button.className = "stmt-ref";
    button.role = "button";
    button.tabIndex = 0;
    button.dataset.stmt = String(targets[i]);
    word.replaceWith(button);
    button.append(word);
  }
  return blocks;
}

/** Display math alone in a block. */
const mathOnly = (el: Element) => el.classList.contains("math-display") || (el.localName === "p" && !!el.querySelector(".katex-display") && ![...el.childNodes].some((n) => (n instanceof Element ? !n.classList.contains("katex-display") : !!n.textContent?.trim())));

/**
 * A statement's block to show on its own: a list item's content, or a paragraph and what goes on with
 * it, displayed math and a list right after it ("Let f, g be integrable." then the properties), but not
 * a proof.
 */
export function statementContent(el: HTMLElement): DocumentFragment {
  const out = document.createDocumentFragment();
  if (el.localName === "li") {
    const copy = el.cloneNode(true) as HTMLElement;
    const p = document.createElement("p");
    p.append(...copy.childNodes);
    out.append(p);
    return out;
  }
  out.append(el.cloneNode(true));
  let next = el.nextElementSibling;
  for (let n = 0; next && n < 3; n++, next = next.nextElementSibling) {
    const list = /^[uo]l$/.test(next.localName) && !/^\s*(proof|pf|reason|why|idea|sketch)\b/i.test(next.textContent ?? "");
    if (!list && !mathOnly(next)) break;
    out.append(next.cloneNode(true));
    if (list) break;
  }
  return out;
}
