// A PDF's numbered statements and the references to them (core/shared/statementRefs.ts), found in its
// text, and a statement as printed: the part of its page it takes up, drawn on its own.
import { Util } from "pdfjs-dist";
import type { getDocument } from "pdfjs-dist";
import { fontStyle, linkLines, statementRows, type Row } from "../shared/statementRefs.ts";

type PDFDocumentProxy = Awaited<ReturnType<typeof getDocument>["promise"]>;
type PDFPageProxy = Awaited<ReturnType<PDFDocumentProxy["getPage"]>>;
type TextItem = { str: string; transform: number[]; width: number; fontName: string; hasEOL: boolean };

/** A reference's text in one text item of a page (`item`: its index among the page's text items, as its text layer has them). */
export interface RefPiece {
  item: number;
  start: number;
  end: number;
  /** Which reference: its index in `PdfLinks.refs`. */
  ref: number;
}

/** A line of a page's text: its text items, and where it is (in points, from the page's top left). */
interface Line {
  page: number;
  items: number[];
  text: string;
  x: number;
  right: number;
  top: number;
  bottom: number;
  margin: boolean;
}

export interface PdfLinks {
  /** Each page's pieces of references (by page number). */
  pieces: Map<number, RefPiece[]>;
  /** The statement each reference opens (an index into `statements`). */
  refs: number[];
  /** Each statement's heading line (an index into `lines`). */
  statements: number[];
  lines: Line[];
}

interface PageText {
  items: TextItem[];
  styles: Record<string, { ascent?: number; descent?: number }>;
  width: number;
  height: number;
  transform: number[];
}

async function pageText(page: PDFPageProxy): Promise<PageText> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items.filter((i): i is (typeof content.items)[number] & TextItem => "str" in i);
  return { items, styles: content.styles, width: viewport.width, height: viewport.height, transform: viewport.transform };
}

/** A page's lines: its text items up to each end of line, where pdf.js marks one. */
function linesOf(pageNumber: number, t: PageText): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  t.items.forEach((item, i) => {
    const tx = Util.transform(t.transform, item.transform);
    const size = Math.hypot(tx[2], tx[3]);
    const style = t.styles[item.fontName] ?? {};
    const top = tx[5] - size * (style.ascent || 0.8);
    const bottom = tx[5] - size * (style.descent || -0.2);
    if (!line) {
      line = { page: pageNumber, items: [], text: "", x: tx[4], right: tx[4], top, bottom, margin: false };
      lines.push(line);
    }
    line.items.push(i);
    line.text += item.str;
    if (item.str.trim()) {
      line.x = Math.min(line.x, tx[4]);
      line.right = Math.max(line.right, tx[4] + item.width);
      line.top = Math.min(line.top, top);
      line.bottom = Math.max(line.bottom, bottom);
    }
    if (item.hasEOL) line = null;
  });
  // A page number or running head: short, at the very top or bottom of the page.
  for (const l of lines) l.margin = l.text.trim().length < 60 && (l.bottom < t.height * 0.12 || l.top > t.height * 0.88);
  return lines.filter((l) => l.text.length > 0);
}

/** The statements of `doc` and the references to them, from its text (no AI). */
export async function findPdfLinks(doc: PDFDocumentProxy, cancelled: () => boolean): Promise<PdfLinks | null> {
  const lines: Line[] = [];
  const texts: PageText[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const t = await pageText(await doc.getPage(p));
    if (cancelled()) return null;
    texts.push(t);
    lines.push(...linesOf(p, t));
  }
  const { statements, refs } = linkLines(lines.map((l) => l.text));
  const pieces = new Map<number, RefPiece[]>();
  refs.forEach((r, ref) => {
    const line = lines[r.line];
    const items = texts[line.page - 1].items;
    let at = 0;
    for (const item of line.items) {
      const len = items[item].str.length;
      const start = Math.max(r.start, at);
      const end = Math.min(r.end, at + len);
      if (start < end) pieces.set(line.page, [...(pieces.get(line.page) ?? []), { item, start: start - at, end: end - at, ref }]);
      at += len;
    }
  });
  return { pieces, refs: refs.map((r) => r.statement), statements: statements.map((s) => s.line), lines };
}

/** A statement as printed: the part of each page it's on, drawn on its own. */
export interface StatementView {
  page: number;
  /** Where it is on its first page, in points: for going to it. */
  rect: { page: number; x: number; y: number; w: number; h: number };
  /** Its parts, one per page, drawn. */
  canvases: HTMLCanvasElement[];
  /** Its text, for screen readers. */
  text: string;
}

/**
 * Draws statement `index` of `links` out of its page (or pages): its heading and the lines after it that
 * belong to it, at `scale` (CSS pixels per point), or smaller to fit `maxWidth`.
 */
export async function drawStatement(doc: PDFDocumentProxy, links: PdfLinks, index: number, scale: number, maxWidth: number): Promise<StatementView> {
  const head = links.statements[index];
  const first = links.lines[head].page;
  const pages = new Map<number, PDFPageProxy>();
  const fonts = new Map<number, PageText>();
  for (const p of [first, first + 1].filter((p) => p <= doc.numPages)) {
    const page = await doc.getPage(p);
    // The fonts' names, which say which text is italic, are known once the page's drawing is prepared.
    await page.getOperatorList();
    pages.set(p, page);
    fonts.set(p, await pageText(page));
  }
  const candidates = links.lines.slice(head).filter((l) => pages.has(l.page));
  const rows: Row[] = candidates.map((l) => {
    const page = pages.get(l.page)!;
    const items = fonts.get(l.page)!.items;
    return {
      page: l.page,
      x: l.x,
      margin: l.margin,
      runs: l.items.map((i) => {
        const font = items[i]?.fontName;
        const name = font && page.commonObjs.has(font) ? (page.commonObjs.get(font) as { name?: string }).name : undefined;
        return { text: items[i]?.str ?? "", style: fontStyle(name) };
      }),
    };
  });
  const kept = statementRows(rows, 0).map((i) => candidates[i]);
  const parts = [...new Set(kept.map((l) => l.page))].map((p) => {
    const part = kept.filter((l) => l.page === p);
    const x0 = Math.max(0, Math.min(...part.map((l) => l.x)) - 4);
    const y0 = Math.max(0, Math.min(...part.map((l) => l.top)) - 3);
    return { p, x0, y0, x1: Math.max(...part.map((l) => l.right)) + 4, y1: Math.max(...part.map((l) => l.bottom)) + 3 };
  });
  scale = Math.min(scale, maxWidth / Math.max(...parts.map((r) => r.x1 - r.x0)));
  const canvases: HTMLCanvasElement[] = [];
  const dpr = window.devicePixelRatio || 1;
  for (const { p, x0, y0, x1, y1 } of parts) {
    const s = scale * dpr;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil((x1 - x0) * s);
    canvas.height = Math.ceil((y1 - y0) * s);
    canvas.style.width = `${(x1 - x0) * scale}px`;
    canvas.style.height = `${(y1 - y0) * scale}px`;
    await pages.get(p)!.render({ canvas, viewport: pages.get(p)!.getViewport({ scale: s, offsetX: -x0 * s, offsetY: -y0 * s }) }).promise;
    canvases.push(canvas);
  }
  const { p, x0, y0, x1, y1 } = parts[0];
  return { page: first, rect: { page: p, x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, canvases, text: kept.map((l) => l.text.trim()).join(" ") };
}
