// A study guide's Markdown as the app reads it: the HTML (math and diagrams left as placeholders),
// the math and the Mermaid diagrams. Shared, so the server checks exactly what the app renders.
import { Marked, type TokenizerAndRendererExtension } from "marked";

export interface GuideParts {
  html: string;
  maths: Array<{ tex: string; display: boolean }>;
  diagrams: string[];
}

export const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function mathExtensions(maths: GuideParts["maths"]): TokenizerAndRendererExtension[] {
  const place = (tex: string, display: boolean) => {
    maths.push({ tex, display });
    return `<span class="math-ph" data-i="${maths.length - 1}"></span>`;
  };
  return [
    {
      name: "blockMath",
      level: "block",
      start: (src) => src.match(/^\$\$/m)?.index,
      tokenizer(src) {
        const m = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/.exec(src);
        if (m) return { type: "blockMath", raw: m[0], text: m[1].trim() };
      },
      renderer: (t) => `<div class="math-display">${place(t.text as string, true)}</div>`,
    },
    {
      name: "inlineMath",
      level: "inline",
      start: (src) => src.indexOf("$"),
      tokenizer(src) {
        const m = /^\$\$([^$]+?)\$\$/.exec(src) ?? /^\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/.exec(src);
        if (m) return { type: "inlineMath", raw: m[0], text: m[1], display: m[0].startsWith("$$") };
      },
      renderer: (t) => place(t.text as string, !!t.display),
    },
  ];
}

export function parseGuide(md: string): GuideParts {
  const maths: GuideParts["maths"] = [];
  const diagrams: string[] = [];
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    extensions: mathExtensions(maths),
    renderer: {
      code({ text, lang }) {
        if ((lang ?? "").trim().toLowerCase() !== "mermaid") return `<pre><code>${escHtml(text)}</code></pre>`;
        diagrams.push(text);
        return `<div class="mermaid-block" data-src="${escHtml(encodeURIComponent(text))}"></div>`;
      },
    },
  });
  const html = marked.parse(md, { async: false }) as string;
  return { html, maths, diagrams };
}
