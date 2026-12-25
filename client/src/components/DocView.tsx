// One document in a pane: PDFs (pdf.js, with selectable text), images, course pages, text files,
// and Office files as text (with a button to open them in Word or PowerPoint).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { PdfViewer } from "../../../core/client/PdfViewer.tsx";
import { useWheelZoom, wheelZoom, ZoomControls } from "../../../core/client/zoom.tsx";
import { formatSize } from "../../../core/shared/format.ts";
import { fullPath } from "../../../shared/docs.ts";
import type { Doc, LibraryCourse } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { CourseTag } from "./CourseTag.tsx";
import { Icon } from "./Icon.tsx";

interface Props {
  doc: Doc | null;
  course?: LibraryCourse;
  /** The sync folder, for the document's full path. */
  syncDir: string;
  /** Opens another document: a course page's link to one of Cherry's copies (`side`: in the other pane). */
  onOpenDoc?: (id: string, side: boolean) => void;
}

export function DocView({ doc, course, syncDir, onOpenDoc }: Props) {
  if (!doc) return <div className="empty-state">This document is no longer in the library. It may have been removed from Canvas, or its course isn't synced.</div>;
  const url = api.docUrl(doc);
  const places = (
    <span className="muted small doc-places" title={doc.places.join("\n")}>
      {doc.places[0]}
      {doc.places.length > 1 ? ` +${doc.places.length - 1}` : ""}
    </span>
  );
  // PDFs: the viewer's toolbar (zoom, pages) carries the document's actions too.
  if (doc.type === "pdf" && doc.path) {
    return (
      <div className="doc-view">
        <PdfViewer
          url={url}
          textLayer
          references
          emptyMessage="Loading…"
          toolbarExtra={
            <>
              {places}
              <DocActions doc={doc} syncDir={syncDir} />
            </>
          }
        />
      </div>
    );
  }
  return <OtherDoc key={doc.id} doc={doc} course={course} syncDir={syncDir} url={url} places={places} onOpenDoc={onOpenDoc} />;
}

/** The zoom a view is drawn at: a number, or (images) "fit", as large as fits but never past full size. */
type Zoom = number | "fit";

interface ZoomProps {
  /** The zoom as chosen, and as drawn ("fit" drawn as a number). */
  zoom: Zoom;
  shown: number;
  setZoom: (z: Zoom) => void;
}

/** Any document but a PDF: its toolbar, with zoom for images, text and pages, and the document. */
function OtherDoc({ doc, course, syncDir, url, places, onOpenDoc }: { doc: Doc; course?: LibraryCourse; syncDir: string; url: string; places: React.ReactNode; onOpenDoc?: Props["onOpenDoc"] }) {
  const zoomable = !!doc.path && ["image", "text", "office", "html"].includes(doc.type);
  const image = doc.type === "image";
  const [zoom, setZoom] = useState<Zoom>(image ? "fit" : 1);
  const [fitZoom, setFitZoom] = useState(1);
  const shown = zoom === "fit" ? fitZoom : zoom;
  // The scrolling view of an image or text, which zooming keeps in place (a page's frame zooms itself).
  const view = useRef<HTMLDivElement>(null);
  const zoomTo = useWheelZoom(view, shown, setZoom);
  return (
    <div className="doc-view">
      <div className="pane-toolbar doc-toolbar">
        {zoomable && (
          <ZoomControls
            zoom={shown}
            onZoom={(z) => zoomTo(z)}
            {...(image ? { fit: { label: "Fit", active: zoom === "fit", onFit: () => zoomTo(fitZoom, () => setZoom("fit")) } } : { onReset: () => zoomTo(1) })}
          />
        )}
        {course && <CourseTag code={course.code || course.name} color={course.color} title={course.name} />}
        <span className="doc-name" title={doc.path ?? doc.name}>
          {doc.name}
        </span>
        {places}
        <span className="spacer" />
        <DocActions doc={doc} syncDir={syncDir} />
      </div>
      <DocBody doc={doc} url={url} onOpenDoc={onOpenDoc} zoom={zoom} shown={shown} setZoom={setZoom} onFitZoom={setFitZoom} view={view} />
    </div>
  );
}

function DocActions({ doc, syncDir }: { doc: Doc; syncDir: string }) {
  return (
    <>
      {doc.path && (
        <>
          <button className="btn small ghost" onClick={() => void api.openDoc(doc.id)} title="Open it in its app on your computer">
            Open in app
          </button>
          <button className="btn small ghost" onClick={() => void api.openDoc(doc.id, true)} title="Show it in the sync folder">
            Show in folder
          </button>
          {syncDir && <CopyPath path={fullPath(syncDir, doc.path)} />}
        </>
      )}
      {doc.canvasUrl && (
        <a className="btn small ghost" href={doc.canvasUrl} target="_blank" rel="noreferrer" title="Open it on Canvas">
          Canvas <Icon name="external" size={12} />
        </a>
      )}
    </>
  );
}

/** Copies the document's full path, to use it in another program. */
function CopyPath({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard access.
    }
  };
  return (
    <button className="btn small ghost" onClick={() => void copy()} title={path}>
      {copied ? "Copied" : "Copy path"}
    </button>
  );
}

/**
 * A course page, or an HTML file, drawn at `shown` (the frame is scaled, and its page laid out to fit).
 * A course page's links to Cherry's copies of files and pages come here (the server gives the page a
 * script that sends their clicks, and its Ctrl+scroll) and open in the other pane, or in this one with Ctrl.
 */
function PageFrame({ url, title, page, onOpenDoc, shown, setZoom }: { url: string; title: string; page: boolean; onOpenDoc?: Props["onOpenDoc"] } & Omit<ZoomProps, "zoom">) {
  const frame = useRef<HTMLIFrameElement>(null);
  // The zoom asked for by Ctrl+scroll events not yet drawn, so quick ones add up.
  const pending = useRef<number | null>(null);
  const shownNow = useRef(shown);
  shownNow.current = shown;
  useEffect(() => {
    pending.current = null;
  }, [shown]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { type?: unknown; id?: unknown; here?: unknown; deltaY?: unknown; deltaMode?: unknown } | null;
      if (d?.type === "open-doc" && typeof d.id === "string" && /^[fp][^/]{1,300}$/.test(d.id)) onOpenDoc?.(d.id, !d.here);
      if (d?.type === "zoom" && typeof d.deltaY === "number" && Number.isFinite(d.deltaY)) {
        pending.current = wheelZoom(pending.current ?? shownNow.current, d.deltaY, d.deltaMode === 1 || d.deltaMode === 2 ? d.deltaMode : 0);
        setZoom(pending.current);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onOpenDoc, setZoom]);
  const scaled = Math.abs(shown - 1) > 0.001 ? { width: `${100 / shown}%`, height: `${100 / shown}%`, transform: `scale(${shown})` } : undefined;
  return (
    <div className="doc-frame-box">
      {/* A new frame for a new copy: one sent to a new address in place stays blank (its page is sandboxed). */}
      <iframe key={url} ref={frame} className={`doc-frame ${page ? "doc-page" : ""}`} src={url} title={title} style={scaled} />
    </div>
  );
}

/** An image, fitted to the view or at a zoom, in `view`. */
function ImageView({ url, alt, zoom, onFitZoom, view: box }: { url: string; alt: string; onFitZoom: (z: number) => void; view: RefObject<HTMLDivElement | null> } & Omit<ZoomProps, "shown" | "setZoom">) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  // The zoom "fit" draws at: as large as fits (inside the margin), never past full size.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !natural?.w || !natural.h) return;
    const measure = () => {
      if (el.clientWidth > 0) onFitZoom(Math.min(1, (el.clientWidth - 48) / natural.w, (el.clientHeight - 48) / natural.h));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [natural, onFitZoom, box]);
  const sized = zoom !== "fit" && natural?.w ? { width: natural.w * zoom, height: natural.h * zoom, maxWidth: "none", maxHeight: "none" } : undefined;
  return (
    <div className="doc-image" ref={box}>
      <img src={url} alt={alt} style={sized} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
    </div>
  );
}

function DocBody({
  doc,
  url,
  onOpenDoc,
  zoom,
  shown,
  setZoom,
  onFitZoom,
  view,
}: { doc: Doc; url: string; onOpenDoc?: Props["onOpenDoc"]; onFitZoom: (z: number) => void; view: RefObject<HTMLDivElement | null> } & ZoomProps) {
  if (!doc.path) {
    return (
      <div className="empty-state">
        <p>
          <b>{doc.name}</b> isn't synced{doc.skipped ? `: ${doc.skipped.replace(/^./, (c) => c.toLowerCase())}` : ""}.
        </p>
        {doc.canvasUrl && (
          <a className="btn small" href={doc.canvasUrl} target="_blank" rel="noreferrer">
            Open on Canvas
          </a>
        )}
      </div>
    );
  }
  switch (doc.type) {
    case "html":
      return <PageFrame url={url} title={doc.name} page={doc.kind === "page"} onOpenDoc={onOpenDoc} shown={shown} setZoom={setZoom} />;
    case "image":
      return <ImageView url={url} alt={doc.name} zoom={zoom} onFitZoom={onFitZoom} view={view} />;
    case "video":
      return (
        <div className="doc-image">
          <video src={url} controls />
        </div>
      );
    case "audio":
      return (
        <div className="doc-image">
          <audio src={url} controls />
        </div>
      );
    case "text":
    case "office":
      return <TextBody doc={doc} shown={shown} view={view} />;
    default:
      return (
        <div className="empty-state">
          <p>
            <b>{doc.name}</b> ({formatSize(doc.size)}) can't be shown here.
          </p>
          <button className="btn small" onClick={() => void api.openDoc(doc.id)}>
            Open in app
          </button>
        </div>
      );
  }
}

/** A text file, or an Office file as text, at a zoom, in `view`. */
function TextBody({ doc, shown, view }: { doc: Doc; shown: number; view: RefObject<HTMLDivElement | null> }) {
  return (
    <div className={doc.type === "text" ? "doc-text" : "doc-office"} ref={view}>
      <div style={{ zoom: shown }}>
        <TextContent doc={doc} />
      </div>
    </div>
  );
}

function TextContent({ doc }: { doc: Doc }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setText(null);
    setError(null);
    api
      .docText(doc.id)
      .then((t) => live && setText(t))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [doc.id, doc.updatedAt, doc.size]);

  if (error) return <div className="empty-state">Could not read {doc.name}: {error}</div>;
  if (text === null) return <div className="empty-state">Loading…</div>;
  if (doc.type === "text") return <pre className="doc-text-body">{text}</pre>;

  const slides = /\.pptx$/i.test(doc.name) ? text.split(/\n\n(?=Slide \d+\n)/) : null;
  return (
    <>
      <div className="banner info doc-office-note">
        Shown as text, so layout, pictures and equations drawn as images are missing.{" "}
        <button className="link-button" onClick={() => void api.openDoc(doc.id)}>
          Open it in {slides ? "PowerPoint" : "Word"}
        </button>{" "}
        for the real thing.
      </div>
      {slides ? (
        slides.map((s, i) => {
          const [head, ...rest] = s.split("\n");
          return (
            <div key={i} className="slide-card">
              <div className="slide-num">{head}</div>
              <div className="slide-text">{rest.join("\n")}</div>
            </div>
          );
        })
      ) : (
        <div className="slide-card doc-word">{text}</div>
      )}
    </>
  );
}
