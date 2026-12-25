// A PDF viewer on pdf.js, from Iris's components/PdfViewer.tsx: pages render lazily as they
// scroll into view, with zoom and fit-to-width. Added here: a text layer, so text can be selected,
// copied and found with the browser's Find (kept once drawn, with pdf.js's handling of a drag's
// selection); the current page in the toolbar; and (optional) references to numbered statements ("by
// Theorem 21"), which open the statement in a popup. Iris's highlights, popovers and scroll
// targets are kept (optional), so both tools can use this file.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useClickOutside } from "./hooks.tsx";
import { drawStatement, findPdfLinks, type PdfLinks, type RefPiece, type StatementView } from "./pdfStatements.ts";
import { useWheelZoom, ZoomControls } from "./zoom.tsx";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type PDFDocumentProxy = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;

/** A rectangle on a page, in PDF points from the page's top-left corner. */
export interface PdfRect {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlight {
  key: string;
  rects: PdfRect[];
  className: string;
  title?: string;
  /** Higher layers are drawn on top. */
  layer: number;
}

interface PageInfo {
  width: number;
  height: number;
}

interface Props {
  url: string | null;
  highlights?: PdfHighlight[];
  scrollTarget?: { rects: PdfRect[]; nonce: number } | null;
  onHighlightClick?: (h: PdfHighlight, pos: { x: number; y: number }) => void;
  onDoubleClick?: (page: number, x: number, y: number) => void;
  onBackgroundClick?: () => void;
  toolbarExtra?: ReactNode;
  popover?: ReactNode;
  popoverPos?: { x: number; y: number } | null;
  emptyMessage: ReactNode;
  busy?: boolean;
  /** Draw a text layer over each page (for selecting and finding text). */
  textLayer?: boolean;
  /** Make references to the document's numbered statements ("Thm 21") open the statement (needs `textLayer`). */
  references?: boolean;
}

/** An open reference: where it is on its page (points), and its statement once drawn. */
interface OpenRef {
  page: number;
  x: number;
  top: number;
  bottom: number;
  statement: number;
  view: StatementView | null | "failed";
}

const NO_HIGHLIGHTS: PdfHighlight[] = [];

export function PdfViewer(props: Props) {
  const { url, scrollTarget } = props;
  const highlights = props.highlights ?? NO_HIGHLIGHTS;
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | number>("fit");
  const [width, setWidth] = useState(800);
  const [hovered, setHovered] = useState<string | null>(null);
  const [flash, setFlash] = useState<PdfRect[] | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [links, setLinks] = useState<PdfLinks | null>(null);
  const [openRef, setOpenRef] = useState<OpenRef | null>(null);
  const [jump, setJump] = useState<{ rects: PdfRect[] } | null>(null);
  const references = !!props.references;

  // Load (or reload) the document. The previous one stays on screen until the new one is ready.
  useEffect(() => {
    if (!url) {
      docRef.current?.loadingTask.destroy();
      docRef.current = null;
      setDoc(null);
      setPages([]);
      return;
    }
    let cancelled = false;
    // Fonts' names say which text is italic: where a statement's italic text ends (pdfStatements.ts).
    const task = pdfjs.getDocument({ url, fontExtraProperties: references });
    task.promise
      .then(async (d) => {
        const infos: PageInfo[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const page = await d.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          infos.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) {
          void d.loadingTask.destroy();
          return;
        }
        const old = docRef.current;
        docRef.current = d;
        setDoc(d);
        setPages(infos);
        setError(null);
        // Give the new pages a moment to render before tearing down the old document.
        if (old) window.setTimeout(() => void old.loadingTask.destroy(), 3000);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => () => void docRef.current?.loadingTask.destroy(), []);

  // The document's statements and the references to them.
  useEffect(() => {
    setLinks(null);
    setOpenRef(null);
    if (!doc || !references) return;
    let cancelled = false;
    findPdfLinks(doc, () => cancelled)
      .then((l) => !cancelled && setLinks(l))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc, references]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // A hidden viewer (another tab shown) has no width; keeping the last one keeps the zoom, and with it the scroll position.
    const measure = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const maxPageWidth = pages.reduce((m, p) => Math.max(m, p.width), 612);
  const fitZoom = Math.max(0.3, Math.min(4, (width - 40) / maxPageWidth));
  const zoom = zoomMode === "fit" ? fitZoom : zoomMode;

  const byPage = useMemo(() => {
    const map = new Map<number, Array<{ h: PdfHighlight; r: PdfRect; i: number }>>();
    const sorted = [...highlights].sort((a, b) => a.layer - b.layer);
    for (const h of sorted) {
      h.rects.forEach((r, i) => {
        const list = map.get(r.page) ?? [];
        list.push({ h, r, i });
        map.set(r.page, list);
      });
    }
    return map;
  }, [highlights]);

  // Scroll to a target region (asked for, or an open reference's statement) and flash it.
  const goTo = (rects: PdfRect[]) => {
    if (!rects.length || !scrollRef.current) return;
    const r = rects[0];
    const pageEl = scrollRef.current.querySelector<HTMLDivElement>(`[data-page="${r.page}"]`);
    if (!pageEl) return;
    const top = pageEl.offsetTop + r.y * zoom - scrollRef.current.clientHeight / 3;
    scrollRef.current.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    setFlash(rects);
    const t = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(t);
  };
  useEffect(() => {
    if (scrollTarget) return goTo(scrollTarget.rects);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTarget?.nonce]);
  useEffect(() => {
    if (jump) return goTo(jump.rects);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  // A reference opens its statement under it (or over it, without room below).
  const open = (el: HTMLElement) => {
    const pageEl = el.closest<HTMLElement>("[data-page]");
    const statement = links?.refs[Number(el.dataset.ref)];
    if (!pageEl || !doc || !links || statement === undefined) return;
    const box = el.getBoundingClientRect();
    const page = pageEl.getBoundingClientRect();
    const at = { page: Number(pageEl.dataset.page), x: (box.left - page.left) / zoom, top: (box.top - page.top) / zoom, bottom: (box.bottom - page.top) / zoom, statement };
    setOpenRef({ ...at, view: null });
    const maxWidth = Math.min(640, (scrollRef.current?.clientWidth ?? 640) - 32);
    drawStatement(doc, links, statement, Math.min(1.5, Math.max(1, zoom)), maxWidth)
      .then((view) => setOpenRef((o) => (o?.statement === statement && o.top === at.top ? { ...o, view } : o)))
      .catch(() => setOpenRef((o) => (o?.statement === statement && o.top === at.top ? { ...o, view: "failed" } : o)));
  };
  const refAt = (e: React.SyntheticEvent) => (references ? (e.target as Element).closest?.<HTMLElement>(".stmt-ref") : null);
  const closeRef = useCallback(() => setOpenRef(null), []);

  // The page at the top third of the view.
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const mark = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    for (const p of el.querySelectorAll<HTMLDivElement>("[data-page]")) {
      if (p.offsetTop <= mark) n = Number(p.dataset.page);
      else break;
    }
    setCurrentPage(n);
  };

  const zoomTo = useWheelZoom(scrollRef, zoom, setZoomMode);

  // Single clicks open a popover; wait briefly so a double click doesn't also open one.
  const clickTimer = useRef<number | undefined>(undefined);
  const onHighlightClick = useCallback(
    (h: PdfHighlight, e: React.MouseEvent) => {
      e.stopPropagation();
      const root = rootRef.current!.getBoundingClientRect();
      const pos = { x: e.clientX - root.left, y: e.clientY - root.top };
      window.clearTimeout(clickTimer.current);
      if (e.detail > 1) return;
      clickTimer.current = window.setTimeout(() => props.onHighlightClick?.(h, pos), 230);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.onHighlightClick],
  );
  const onPageDoubleClick = useCallback(
    (page: number, x: number, y: number) => {
      window.clearTimeout(clickTimer.current);
      props.onDoubleClick?.(page, x, y);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.onDoubleClick],
  );

  return (
    <div className="pdf-viewer" ref={rootRef}>
      <div className="pane-toolbar">
        <ZoomControls
          zoom={zoom}
          onZoom={(z) => zoomTo(z)}
          fit={{ label: "Fit width", active: zoomMode === "fit", onFit: () => zoomTo(fitZoom, () => setZoomMode("fit")) }}
        />
        {pages.length > 0 && <span className="muted small">{pages.length === 1 ? "1 page" : `Page ${currentPage} of ${pages.length}`}</span>}
        {props.busy && <span className="spinner small" title="Working" />}
        <span className="spacer" />
        {props.toolbarExtra}
      </div>
      <div
        className="pdf-scroll"
        ref={scrollRef}
        onClick={(e) => {
          const ref = refAt(e);
          // Not when the click ends selecting part of the reference.
          if (ref && document.getSelection()?.isCollapsed !== false) open(ref);
          else if (!ref) props.onBackgroundClick?.();
        }}
        onKeyDown={(e) => {
          const ref = refAt(e);
          if (ref && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            open(ref);
          }
        }}
        onScroll={onScroll}
      >
        {!doc && !error && <div className="empty-state">{props.emptyMessage}</div>}
        {error && !doc && <div className="empty-state">Could not display the PDF: {error}</div>}
        {doc &&
          pages.map((info, i) => (
            <PdfPage
              key={i}
              doc={doc}
              index={i}
              info={info}
              zoom={zoom}
              rootRef={scrollRef}
              items={byPage.get(i + 1) ?? []}
              flash={flash?.filter((r) => r.page === i + 1) ?? []}
              hovered={hovered}
              setHovered={setHovered}
              onHighlightClick={onHighlightClick}
              onDoubleClick={onPageDoubleClick}
              textLayer={!!props.textLayer}
              refs={links?.pieces.get(i + 1)}
              popover={
                openRef?.page === i + 1 && (
                  <StatementPopover
                    at={openRef}
                    zoom={zoom}
                    scrollRef={scrollRef}
                    onClose={closeRef}
                    onGoTo={(view) => {
                      setOpenRef(null);
                      setJump({ rects: [view.rect] });
                    }}
                  />
                )
              }
            />
          ))}
      </div>
      {props.popover && props.popoverPos && (
        <div
          className="pdf-popover"
          style={{
            left: Math.max(8, Math.min(props.popoverPos.x - 40, (rootRef.current?.clientWidth ?? 600) - 440)),
            top: Math.min(props.popoverPos.y + 14, (rootRef.current?.clientHeight ?? 600) - 120),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {props.popover}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------- selecting text

/**
 * Text layers, and the selection: from pdf.js's viewer (TextLayerBuilder), which this viewer doesn't
 * use. Over a gap between lines, a drag's pointer is on the text layer itself, and the browser ends
 * the selection far from it (lines past it, or before where the drag began), so text drops in and
 * out of the selection as the pointer moves. While a layer is being selected in it has the class
 * "selecting", which stretches its endOfContent block (unselectable) under its text, so gaps are on
 * that block instead. (pdf.js also moves the block within the text in Chromium before 148 and in
 * Safari; Cerulean's Chromium is newer.)
 */
const textLayers = new Set<HTMLElement>();
let listening: AbortController | null = null;

/** Keeps a drag's selection steady in `layer`, a drawn text layer; returns how to stop. */
function steadySelection(layer: HTMLElement): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  layer.append(end);
  const onDown = () => layer.classList.add("selecting");
  layer.addEventListener("mousedown", onDown);
  textLayers.add(layer);
  if (!listening) {
    listening = new AbortController();
    const { signal } = listening;
    let pointerDown = false;
    const done = () => textLayers.forEach((l) => l.classList.remove("selecting"));
    document.addEventListener("pointerdown", () => (pointerDown = true), { signal });
    document.addEventListener("pointerup", () => ((pointerDown = false), done()), { signal });
    window.addEventListener("blur", () => ((pointerDown = false), done()), { signal });
    document.addEventListener("keyup", () => !pointerDown && done(), { signal });
    document.addEventListener(
      "selectionchange",
      () => {
        const sel = document.getSelection();
        const ranges: Range[] = [];
        for (let i = 0; i < (sel?.rangeCount ?? 0); i++) {
          const r = sel!.getRangeAt(i);
          if (!r.collapsed || pointerDown) ranges.push(r);
        }
        for (const l of textLayers) l.classList.toggle("selecting", ranges.some((r) => r.intersectsNode(l)));
      },
      { signal },
    );
  }
  return () => {
    layer.removeEventListener("mousedown", onDown);
    layer.classList.remove("selecting");
    end.remove();
    textLayers.delete(layer);
    if (!textLayers.size) {
      listening?.abort();
      listening = null;
    }
  };
}

interface PageProps {
  doc: PDFDocumentProxy;
  index: number;
  info: PageInfo;
  zoom: number;
  rootRef: RefObject<HTMLDivElement | null>;
  items: Array<{ h: PdfHighlight; r: PdfRect; i: number }>;
  flash: PdfRect[];
  hovered: string | null;
  setHovered: (key: string | null) => void;
  onHighlightClick: (h: PdfHighlight, e: React.MouseEvent) => void;
  onDoubleClick: (page: number, x: number, y: number) => void;
  textLayer: boolean;
  /** The page's references to statements, in its text layer. */
  refs?: RefPiece[];
  popover?: ReactNode;
}

function PdfPage({ doc, index, info, zoom, rootRef, items, flash, hovered, setHovered, onHighlightClick, onDoubleClick, textLayer, refs, popover }: PageProps) {
  const ref = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(index < 2);
  // Whether the page has been near the view: its text layer is drawn then, and kept.
  const [seen, setSeen] = useState(index < 2);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Several changes can arrive at once (fast scrolling); the last one is the page's state now.
    const io = new IntersectionObserver(
      (entries) => {
        const near = entries[entries.length - 1].isIntersecting;
        setVisible(near);
        if (near) setSeen(true);
      },
      { root: rootRef.current, rootMargin: "800px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootRef]);

  // The text layer, drawn once and kept: a selection in it is lost if it's drawn again, which
  // happened when a drag scrolled the page out of range, or the zoom changed. A new zoom re-measures
  // its text in place instead, as pdf.js's viewer does.
  const text = useRef<{ layer: pdfjs.TextLayer; page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> } | null>(null);
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  // Counts text layers drawn, so references are marked in each.
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const container = textRef.current;
    if (!textLayer || !seen || !container) return;
    let cancelled = false;
    let layer: pdfjs.TextLayer | null = null;
    let unbind: (() => void) | null = null;
    doc
      .getPage(index + 1)
      .then(async (page) => {
        if (cancelled) return;
        container.replaceChildren();
        layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container, viewport: page.getViewport({ scale: zoomNow.current }) });
        await layer.render();
        if (cancelled) return;
        layer.update({ viewport: page.getViewport({ scale: zoomNow.current }) }); // Zoomed while it was drawn.
        text.current = { layer, page };
        unbind = steadySelection(container);
        setDrawn((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      layer?.cancel();
      unbind?.();
      text.current = null;
      container.replaceChildren();
    };
  }, [doc, index, textLayer, seen]);
  useEffect(() => {
    text.current?.layer.update({ viewport: text.current.page.getViewport({ scale: zoom }) });
  }, [zoom]);

  // References: their text in the text layer, wrapped to be clicked or focused.
  useEffect(() => {
    const layer = text.current?.layer;
    if (!layer || !refs?.length) return;
    const divs = layer.textDivs;
    const strs = layer.textContentItemsStr;
    const touched = new Set<number>();
    for (const p of [...refs].sort((a, b) => b.item - a.item || b.start - a.start)) {
      const div = divs[p.item];
      const node = div?.firstChild;
      if (!(node instanceof Text) || !touched.has(p.item) && div.textContent !== strs[p.item] || p.end > node.length) continue;
      touched.add(p.item);
      node.splitText(p.end);
      const word = node.splitText(p.start);
      const span = document.createElement("span");
      span.className = "stmt-ref";
      span.dataset.ref = String(p.ref);
      span.role = "button";
      span.tabIndex = 0;
      word.replaceWith(span);
      span.append(word);
    }
    return () => {
      for (const i of touched) if (divs[i]) divs[i].textContent = strs[i];
    };
  }, [refs, drawn]);

  useEffect(() => {
    if (!visible) {
      holder.current?.replaceChildren();
      return;
    }
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let retry: number | undefined;
    const draw = (attempt: number) =>
      doc
        .getPage(index + 1)
        .then((page) => {
          if (cancelled) return;
          const dpr = window.devicePixelRatio || 1;
          const viewport = page.getViewport({ scale: zoom * dpr });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          task = page.render({ canvas, viewport });
          return task.promise.then(() => {
            if (cancelled || !holder.current) return;
            canvas.className = "pdf-canvas";
            holder.current.replaceChildren(canvas);
          });
        })
        .catch((err: Error) => {
          if (cancelled || err?.name === "RenderingCancelledException") return;
          // Otherwise the page would stay blank, or show an older version, until the next change.
          if (attempt < 2) retry = window.setTimeout(() => void draw(attempt + 1), 300 * (attempt + 1));
          else console.warn(`Could not draw page ${index + 1} of the PDF:`, err);
        });
    void draw(0);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      task?.cancel();
    };
  }, [doc, index, zoom, visible]);

  return (
    <div
      ref={ref}
      className="pdf-page"
      data-page={index + 1}
      style={{ width: info.width * zoom, height: info.height * zoom, ["--total-scale-factor" as string]: String(zoom) }}
      onDoubleClick={(e) => {
        const r = ref.current!.getBoundingClientRect();
        onDoubleClick(index + 1, (e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom);
      }}
    >
      <div className="pdf-canvas-holder" ref={holder} />
      {textLayer && <div className="textLayer" ref={textRef} />}
      {(items.length > 0 || flash.length > 0) && (
        <div className="pdf-overlay">
          {items.map(({ h, r, i }) => (
            <div
              key={`${h.key}:${i}`}
              className={`hl ${h.className}${hovered === h.key ? " hover" : ""}`}
              style={{ left: r.x * zoom, top: r.y * zoom, width: r.w * zoom, height: r.h * zoom }}
              title={h.title}
              onMouseEnter={() => setHovered(h.key)}
              onMouseLeave={() => setHovered(null)}
              onClick={(e) => onHighlightClick(h, e)}
            />
          ))}
          {flash.map((r, i) => (
            <div key={`flash${i}`} className="hl hl-flash" style={{ left: r.x * zoom, top: r.y * zoom, width: r.w * zoom, height: r.h * zoom }} />
          ))}
        </div>
      )}
      {popover}
    </div>
  );
}

/**
 * A reference's statement, as printed, by the reference on its page (so it scrolls with it): under it,
 * or over it when there's no room below, and kept inside the view sideways. Escape or a click outside
 * closes it.
 */
function StatementPopover({
  at,
  zoom,
  scrollRef,
  onClose,
  onGoTo,
}: {
  at: OpenRef;
  zoom: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onGoTo: (view: StatementView) => void;
}) {
  const ref = useClickOutside(true, onClose);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const { view } = at;
  useLayoutEffect(() => {
    const el = ref.current;
    const scroller = scrollRef.current;
    const page = el?.parentElement;
    if (!el || !scroller || !page) return;
    const outer = scroller.getBoundingClientRect();
    // The view, without its scroll bars.
    const view = { left: outer.left + scroller.clientLeft, top: outer.top + scroller.clientTop, right: outer.left + scroller.clientLeft + scroller.clientWidth, bottom: outer.top + scroller.clientTop + scroller.clientHeight };
    const box = page.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    // Sideways: from the reference, kept inside the view.
    const left = Math.min(Math.max(at.x * zoom - 24, view.left - box.left + 8), view.right - box.left - w - 8);
    // Under the reference, unless it would run past the view's bottom and fits above.
    const below = at.bottom * zoom + 6;
    const above = at.top * zoom - 6 - h;
    const top = box.top + below + h > view.bottom && box.top + above > view.top ? above : below;
    setPlace({ left, top });
  }, [at, zoom, view, ref, scrollRef]);
  return (
    <div
      ref={ref}
      className="stmt-pop"
      style={place ?? { left: at.x * zoom, top: at.bottom * zoom + 6, visibility: "hidden" }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {view === null ? (
        <span className="spinner small" title="Loading" />
      ) : view === "failed" ? (
        <span className="muted small">Couldn't draw this statement.</span>
      ) : (
        <>
          <div className="stmt-pop-print" role="img" aria-label={view.text} ref={(el) => el?.replaceChildren(...view.canvases)} />
          <div className="stmt-pop-foot">
            <button className="link-button small" onClick={() => onGoTo(view)}>
              Go to page {view.page}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
