// Zooming a document view: the steps of the − and + buttons, Ctrl+scroll for finer zoom (a trackpad
// pinch comes as Ctrl+scroll too), and the controls. Either way the view keeps the reader's place.
// Used by the PDF viewer and by Cherry's views of images, text and study guides.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { stepZoom, wheelZoom } from "./zoomSteps.ts";

export { stepZoom, wheelZoom } from "./zoomSteps.ts";

/** Something at a spot in a view, and where on it the spot is (fractions of its box). */
interface Target {
  /** Its box now; null once it's gone. */
  box: () => DOMRect | null;
  fx: number;
  fy: number;
}

/** A spot in a view's content, held at a point of the window while the zoom changes. */
interface Held {
  /** What's at the spot, most precise first: the character of text there, then each element out to the view's child. */
  targets: Target[];
  x: number;
  y: number;
  /** The zoom when it was taken, and the zoom it waits for. */
  from: number;
  to: number;
}

/** The box of the character at `index` in `node`. */
function charBox(node: Text, index: number): DOMRect | null {
  if (!node.isConnected || index >= node.length) return null;
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  return range.getClientRects()[0] ?? null;
}

/**
 * The character of text at a point of the window, if there's one on the line there. A visible one: a
 * space can fall at the end of a line once the text rewraps, where it isn't drawn and has no box.
 */
function charAt(x: number, y: number): { node: Text; index: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const p = doc.caretPositionFromPoint?.(x, y);
  const r = p ? null : doc.caretRangeFromPoint?.(x, y);
  const node = p ? p.offsetNode : r?.startContainer;
  const offset = p ? p.offset : (r?.startOffset ?? 0);
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const text = (node as Text).data;
  let index = -1;
  for (let d = 0; d < 40 && index < 0; d++) {
    for (const i of [offset + d, offset - 1 - d]) if (index < 0 && i >= 0 && i < text.length && /\S/.test(text[i])) index = i;
  }
  if (index < 0) return null;
  // A point between lines or beside the text gives the nearest character, which may be far off.
  const box = charBox(node as Text, index);
  if (!box || y < box.top - box.height / 2 || y > box.bottom + box.height / 2) return null;
  return { node: node as Text, index };
}

/**
 * What's at a point of the window in `el`'s content. The character of text there keeps its place
 * best: text rewrapped at a new zoom moves by lines, so a paragraph or the page it's on would land
 * the view elsewhere. The elements it's in (or that are at the point) are the fallback: an image, a
 * diagram, a PDF page redrawn.
 */
function targetsAt(el: HTMLElement, x: number, y: number): Target[] {
  const targets: Target[] = [];
  const add = (box: () => DOMRect | null) => {
    const r = box();
    if (r && r.width > 0 && r.height > 0) targets.push({ box, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height });
  };
  const char = charAt(x, y);
  const inView = char && el.contains(char.node) ? char : null;
  if (inView) add(() => charBox(inView.node, inView.index));
  for (let n = inView?.node.parentElement ?? document.elementFromPoint(x, y); n && n !== el && el.contains(n); n = n.parentElement) {
    const node = n;
    add(() => (node.isConnected ? node.getBoundingClientRect() : null));
  }
  return targets;
}

/** The middle of a view, in the window. */
function middle(view: HTMLElement): { x: number; y: number } {
  const b = view.getBoundingClientRect();
  return { x: b.left + view.clientLeft + view.clientWidth / 2, y: b.top + view.clientTop + view.clientHeight / 2 };
}

/** Scrolls `view` so the first of `targets` still there has its spot at (x, y) again. */
function bringBack(view: HTMLElement, targets: Target[], x: number, y: number) {
  for (const t of targets) {
    const r = t.box();
    if (!r || !r.width || !r.height) continue;
    view.scrollLeft += r.left + t.fx * r.width - x;
    view.scrollTop += r.top + t.fy * r.height - y;
    return;
  }
}

/** Where a view is: what's at its middle (nothing when it's at the top, where it stays), and its size. */
interface Place {
  targets: Target[];
  width: number;
  height: number;
}

function placeOf(view: HTMLElement): Place {
  const m = middle(view);
  return { targets: view.scrollTop > 0 ? targetsAt(view, m.x, m.y) : [], width: view.clientWidth, height: view.clientHeight };
}

/**
 * Zooming `scrollRef`'s element keeps the reader's place. Ctrl+scroll zooms around the spot under
 * the pointer, and the zoom this returns (for buttons) around the middle of the view. Anything else
 * that changes the layout (the window zoomed, the pane resized, a "fit" zoom following it) keeps
 * what was at the middle there. A view at the top stays at the top. `zoom` is the zoom shown now.
 */
export function useWheelZoom(scrollRef: RefObject<HTMLElement | null>, zoom: number, setZoom: (z: number) => void): (to: number, change?: () => void) => void {
  const latest = useRef({ zoom, setZoom });
  latest.current = { zoom, setZoom };
  // The element, once it's there (a view may show it only after loading).
  const [el, setEl] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (scrollRef.current !== el) setEl(scrollRef.current);
  });
  // The spot to keep in place, until the new zoom is drawn. Scroll events before then add up.
  const held = useRef<Held | null>(null);
  const hold = (view: HTMLElement, x: number, y: number) => {
    const z = latest.current.zoom;
    held.current = { targets: targetsAt(view, x, y), x, y, from: z, to: z };
    return held.current;
  };
  // Where the view is, as last scrolled or put back.
  const place = useRef<Place | null>(null);
  const resized = (view: HTMLElement, p: Place) => view.clientWidth !== p.width || view.clientHeight !== p.height;

  useEffect(() => {
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const h = held.current ?? hold(el, e.clientX, e.clientY);
      h.to = wheelZoom(h.to, e.deltaY, e.deltaMode);
      if (Math.abs(h.to - h.from) < 0.001) held.current = null;
      else latest.current.setZoom(h.to);
    };
    place.current = placeOf(el);
    let frame = 0;
    const onScroll = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        // Resized and not yet put back (the browser scrolls as the layout changes): keep the place from before.
        if (place.current && resized(el, place.current)) return;
        place.current = placeOf(el);
      });
    };
    const sizes = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return; // Hidden: the place is kept for when it's back.
      const p = place.current;
      if (p && resized(el, p)) {
        const m = middle(el);
        bringBack(el, p.targets, m.x, m.y);
      }
      place.current = placeOf(el);
    });
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", onScroll, { passive: true });
    sizes.observe(el);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [el]);

  const drawn = useRef(zoom);
  useLayoutEffect(() => {
    const was = drawn.current;
    drawn.current = zoom;
    const view = scrollRef.current;
    if (!view) return;
    const h = held.current;
    if (h && Math.abs(zoom - h.to) <= 0.001) {
      // The zoom asked for: the same spot at the same point again.
      held.current = null;
      bringBack(view, h.targets, h.x, h.y);
    } else if (h && Math.abs(zoom - h.from) <= 0.001) {
      return;
    } else {
      // Zoomed some other way.
      held.current = null;
      if (Math.abs(zoom - was) <= 0.001 || !place.current) return;
      const m = middle(view);
      bringBack(view, place.current.targets, m.x, m.y);
    }
    place.current = placeOf(view);
  }, [zoom, scrollRef]);

  // `change` makes the change when it isn't setZoom(to) (a "fit" mode that comes to `to`).
  return (to, change = () => latest.current.setZoom(to)) => {
    const view = scrollRef.current;
    if (view && view.scrollTop > 0 && Math.abs(to - latest.current.zoom) > 0.001) {
      const m = middle(view);
      (held.current ?? hold(view, m.x, m.y)).to = to;
    }
    change();
  };
}

/**
 * − and + with the zoom between them. `onReset` makes the percentage a button (back to 100%); `fit`
 * adds a button for the zoom that fits the view.
 */
export function ZoomControls(props: { zoom: number; onZoom: (z: number) => void; onReset?: () => void; fit?: { label: string; active: boolean; onFit: () => void } }): ReactNode {
  const { zoom, onZoom, onReset, fit } = props;
  const percent = `${Math.round(zoom * 100)}%`;
  return (
    <>
      <button className="btn small ghost icon" title="Zoom out (Ctrl+scroll)" onClick={() => onZoom(stepZoom(zoom, -1))}>
        −
      </button>
      {onReset ? (
        <button className="btn small ghost zoom-label" title="Back to 100%" onClick={onReset}>
          {percent}
        </button>
      ) : (
        <span className="zoom-label">{percent}</span>
      )}
      <button className="btn small ghost icon" title="Zoom in (Ctrl+scroll)" onClick={() => onZoom(stepZoom(zoom, 1))}>
        +
      </button>
      {fit && (
        <button className={`btn small ghost ${fit.active ? "active" : ""}`} onClick={fit.onFit}>
          {fit.label}
        </button>
      )}
    </>
  );
}
