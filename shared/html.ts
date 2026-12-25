// Reading Canvas HTML (assignment descriptions, pages, the syllabus, announcements) without a DOM:
// the files and websites it links to, and its text. Also web addresses written out in plain text.

/** Ids of Canvas files linked from `html` (links and images to /courses/…/files/123 or /files/123). */
export function linkedFileIds(html: string | null | undefined): number[] {
  if (!html) return [];
  const ids = new Set<number>();
  for (const m of html.matchAll(/\/files\/(\d+)(?=[/?"'#\s]|$)/g)) ids.add(Number(m[1]));
  // Canvas also tags file links with data-api-endpoint=".../files/123".
  return [...ids];
}

/** The course's own pages `html` links to (…/courses/<courseId>/pages/<page>), by their address names. */
export function linkedPageUrls(html: string | null | undefined, courseId: number): string[] {
  if (!html) return [];
  const urls = new Set<string>();
  for (const m of html.matchAll(new RegExp(`/courses/${courseId}/pages/([^"'?#\\s<>/]+)`, "g"))) {
    try {
      urls.add(decodeURIComponent(m[1]));
    } catch {
      urls.add(m[1]);
    }
  }
  return [...urls];
}

export interface WebLink {
  url: string;
  /** The link's words; its site when it has none, or they're just its address. */
  label: string;
}

/**
 * Links in `html` to other websites ("Online Problem Set #7" on lms.example.edu), each once, in order.
 * Links within Canvas (`canvasHost`, or relative) are left out: its files and pages are found otherwise.
 */
export function webLinks(html: string | null | undefined, canvasHost: string): WebLink[] {
  if (!html) return [];
  const out = new Map<string, string>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(m[1]);
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(decodeEntities((href[1] ?? href[2] ?? href[3]).trim()));
    } catch {
      continue;
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.host === canvasHost || out.has(url.href)) continue;
    const words = htmlToText(m[2]).replace(/\s+/g, " ").trim();
    out.set(url.href, !words || /^(https?:\/\/|www\.)/i.test(words) ? url.host : words);
  }
  return [...out].map(([url, label]) => ({ url, label }));
}

/**
 * Web addresses written out in plain text (a calendar feed's descriptions), each once, in order. An
 * address on a line of its own is named by the short line above it, as feeds often put it
 * ("Image Processing", then its address); otherwise by where it goes ("py.example.edu/fall26/labs/…").
 */
export function textLinks(text: string | null | undefined): WebLink[] {
  if (!text) return [];
  const out = new Map<string, WebLink>();
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  lines.forEach((line, n) => {
    for (const m of line.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      // Sentence punctuation after an address isn't part of it.
      let raw = m[0].replace(/[.,;:!?]+$/, "");
      if (raw.endsWith(")") && !raw.includes("(")) raw = raw.slice(0, -1);
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        continue;
      }
      // The same page with or without a slash at the end is listed once.
      const key = url.href.replace(/\/$/, "");
      if (out.has(key)) continue;
      const above = lines.slice(0, n).findLast((l) => l);
      const named = line === m[0] && above && above.length <= 80 && !/https?:\/\//i.test(above);
      out.set(key, { url: url.href, label: named ? above : `${url.host}${url.pathname.replace(/\/$/, "")}` });
    }
  });
  return [...out.values()];
}

/**
 * Text without what its links already show (for a description shown with its links): addresses on
 * lines of their own and the names written above them; null when that's all there was.
 */
export function textWithoutLinks(text: string | undefined, links: WebLink[] = []): string | null {
  if (!text) return null;
  const href = (s: string) => {
    try {
      return new URL(s).href;
    } catch {
      return null;
    }
  };
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const link = links.find((l) => l.url === href(line.trim()));
    if (!link) {
      kept.push(line);
      continue;
    }
    if (kept.length && kept[kept.length - 1].trim() === link.label) kept.pop();
  }
  const rest = kept.join("\n").trim();
  return rest && !(links.length === 1 && links[0].label === rest.replace(/\s+/g, " ")) ? rest : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** The text of `html`, with line breaks for paragraphs, list items and table rows. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote|pre|section)>/gi, "\n")
    .replace(/<(td|th)\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(text)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
