// Rendering a study guide: Markdown (marked), math (KaTeX) and diagrams (Mermaid, inline SVG).
// The AI writes the guide from course documents, so its HTML is sanitized before it's shown: no
// scripts, event handlers or javascript: links survive. KaTeX and Mermaid output is added after
// sanitizing, from their own (escaping) renderers.
import DOMPurify from "dompurify";
import katex from "katex";
import { escHtml as esc, parseGuide } from "../../../shared/guideMarkdown.ts";

interface Rendered {
  html: string;
}

export function renderMarkdown(md: string): Rendered {
  const { html: raw, maths } = parseGuide(md);
  const clean = DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true, svg: true, svgFilters: true },
    ADD_TAGS: ["details", "summary"],
    FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed", "foreignObject"],
    ALLOW_DATA_ATTR: true,
  });
  const html = clean.replace(/<span class="math-ph" data-i="(\d+)"><\/span>/g, (_m, i: string) => {
    const { tex, display } = maths[Number(i)];
    return katex.renderToString(tex, { throwOnError: false, displayMode: display, trust: false, strict: "ignore" });
  });
  return { html };
}

let mermaidReady: Promise<typeof import("mermaid").default> | null = null;
let seq = 0;

/**
 * Mermaid wraps a long label only when the label measures exactly its wrapping width (200px). On a
 * zoomed page (Ctrl+= in Cerulean, a browser's zoom) the measurement comes back a hair off, the label
 * stays on one line, and its box cuts it off. A label's width within 0.05px of a whole number is
 * taken as that number, so the comparison holds at any zoom.
 */
function snapLabelWidths() {
  const own = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const r = own.call(this);
    if (this.parentElement?.localName !== "foreignObject") return r;
    const whole = Math.round(r.width);
    return Math.abs(r.width - whole) < 0.05 ? new DOMRect(r.x, r.y, whole, r.height) : r;
  };
}

/** Whether any label of a drawn diagram spills out of the box it was given (none while it's hidden). */
function labelsSpill(svg: SVGSVGElement): boolean {
  return [...svg.querySelectorAll("foreignObject")].some((fo) => {
    const box = fo.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(fo);
    const text = range.getBoundingClientRect();
    if (!box.width || !text.width) return false;
    return text.left < box.left - 1 || text.right > box.right + 1 || text.top < box.top - 1 || text.bottom > box.bottom + 1;
  });
}

/** The diagram with its labels as SVG text, which Mermaid wraps by measuring each line itself. */
function withSvgLabels(src: string): string {
  const init = `%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%\n`;
  const front = /^\s*---\n[\s\S]*?\n---\n/.exec(src)?.[0] ?? "";
  return front + init + src.slice(front.length);
}

/**
 * Draws the guide's Mermaid diagrams inside `root`. A diagram that doesn't parse shows its source; one
 * whose labels still don't fit their boxes is drawn again with its labels as SVG text.
 */
export async function renderDiagrams(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLDivElement>(".mermaid-block[data-src]:not([data-done])")];
  if (!blocks.length) return;
  mermaidReady ??= import("mermaid").then((m) => {
    snapLabelWidths();
    m.default.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif" });
    return m.default;
  });
  const mermaid = await mermaidReady;
  for (const b of blocks) {
    b.dataset.done = "1";
    const src = decodeURIComponent(b.dataset.src!);
    try {
      const { svg } = await mermaid.render(`mmd-${++seq}`, src);
      b.innerHTML = svg;
      const drawn = b.querySelector("svg");
      if (drawn && labelsSpill(drawn)) {
        try {
          b.innerHTML = (await mermaid.render(`mmd-${++seq}`, withSvgLabels(src))).svg;
          b.dataset.labels = "svg";
        } catch {
          // Keep the first drawing.
          document.getElementById(`dmmd-${seq}`)?.remove();
        }
      }
    } catch (err) {
      b.classList.add("mermaid-error");
      b.innerHTML = `<div class="mermaid-error-head">This diagram couldn't be drawn: ${esc(String((err as Error).message ?? err).split("\n")[0])}</div><pre>${esc(src)}</pre>`;
      // Mermaid leaves an error graphic in the page body; remove it.
      document.getElementById(`dmmd-${seq}`)?.remove();
    }
  }
}
