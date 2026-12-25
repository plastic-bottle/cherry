// The panes side by side, each with a tab strip. Tabs can be dragged between panes (or onto the
// split button to make a new pane); the splitters between panes resize them.
import { useRef, useState, type ReactNode } from "react";
import { MAX_PANES, type Layout } from "../lib/layout.ts";
import { Icon, type IconName } from "./Icon.tsx";

export interface TabInfo {
  title: string;
  icon: IconName;
  busy?: boolean;
  /** Course color dot. */
  hue?: number;
}

interface Props {
  layout: Layout;
  tabInfo: (tab: string) => TabInfo;
  render: (tab: string) => ReactNode;
  onActivate: (paneId: string, tab: string) => void;
  onClose: (paneId: string, tab: string) => void;
  onMove: (tab: string, fromId: string, toId: string | null, before: string | null) => void;
  onResize: (sizes: number[]) => void;
  onFocus: (paneId: string) => void;
}

const DRAG = "application/x-course-desk-tab";

export function Panes(props: Props) {
  const { layout } = props;
  const rowRef = useRef<HTMLDivElement>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const dragSplit = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    const row = rowRef.current!;
    const els = [...row.querySelectorAll<HTMLDivElement>(":scope > .tab-pane")];
    const widths = els.map((el) => el.getBoundingClientRect().width);
    const total = widths.reduce((a, b) => a + b, 0);
    const sizes = layout.panes.map((p) => p.size);
    const sum = sizes.reduce((a, b) => a + b, 0);
    const startX = e.clientX;
    const a0 = widths[i];
    const b0 = widths[i + 1];
    document.body.classList.add("dragging");
    const move = (ev: MouseEvent) => {
      const dx = Math.max(-a0 + 220, Math.min(b0 - 220, ev.clientX - startX));
      const next = [...sizes];
      next[i] = ((a0 + dx) / total) * sum;
      next[i + 1] = ((b0 - dx) / total) * sum;
      props.onResize(next);
    };
    const up = () => {
      document.body.classList.remove("dragging");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const readDrag = (e: React.DragEvent): { tab: string; from: string } | null => {
    try {
      return JSON.parse(e.dataTransfer.getData(DRAG));
    } catch {
      return null;
    }
  };

  return (
    <div className="panes" ref={rowRef}>
      {layout.panes.map((p, i) => (
        <PaneFragment key={p.id}>
          {i > 0 && <div className="splitter" onMouseDown={dragSplit(i - 1)} />}
          <div
            className={`tab-pane ${layout.focused === p.id && layout.panes.length > 1 ? "focused" : ""}`}
            style={{ flex: `${p.size} 1 0` }}
            onMouseDown={() => layout.focused !== p.id && props.onFocus(p.id)}
          >
            <div
              className={`tabs pane-tabs ${dropTarget === p.id ? "drop" : ""}`}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG)) return;
                e.preventDefault();
                setDropTarget(p.id);
              }}
              onDragLeave={() => setDropTarget((d) => (d === p.id ? null : d))}
              onDrop={(e) => {
                setDropTarget(null);
                const d = readDrag(e);
                if (!d) return;
                const before = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab ?? null;
                props.onMove(d.tab, d.from, p.id, before === d.tab ? null : before);
              }}
            >
              <div className="tab-strip">
                {p.tabs.map((t) => {
                  const info = props.tabInfo(t);
                  return (
                    <div
                      key={t}
                      data-tab={t}
                      className={`tab ${p.active === t ? "active" : ""}`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG, JSON.stringify({ tab: t, from: p.id }));
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          props.onClose(p.id, t);
                        }
                      }}
                      onClick={() => props.onActivate(p.id, t)}
                      title={info.title}
                    >
                      {info.busy ? <span className="spinner small" /> : info.hue !== undefined ? <span className="course-dot" style={{ ["--course-h" as string]: String(info.hue) }} /> : <Icon name={info.icon} size={13} />}
                      <span className="tab-title">{info.title}</span>
                      <button
                        className="tab-close"
                        title="Close"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onClose(p.id, t);
                        }}
                      >
                        <Icon name="close" size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {layout.panes.length < MAX_PANES && p.active && (
                <button
                  className={`btn small ghost icon split-btn ${dropTarget === `${p.id}:split` ? "active" : ""}`}
                  title="Move this tab to a new pane on the right (or drop a tab here)"
                  onClick={() => p.active && props.onMove(p.active, p.id, null, null)}
                  onDragOver={(e) => {
                    if (!e.dataTransfer.types.includes(DRAG)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTarget(`${p.id}:split`);
                  }}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(e) => {
                    e.stopPropagation();
                    setDropTarget(null);
                    const d = readDrag(e);
                    if (d) props.onMove(d.tab, d.from, null, null);
                  }}
                >
                  <Icon name="split" />
                </button>
              )}
            </div>
            <div className="pane-body">
              {p.tabs.map((t) => (
                <div key={t} className="tab-body" style={{ display: p.active === t ? undefined : "none" }}>
                  {props.render(t)}
                </div>
              ))}
              {p.tabs.length === 0 && <div className="empty-state">Open a document from the library.</div>}
            </div>
          </div>
        </PaneFragment>
      ))}
    </div>
  );
}

const PaneFragment = ({ children }: { children: ReactNode }) => <>{children}</>;
