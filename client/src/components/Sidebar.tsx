// The library: each course's modules (in Canvas's order) and files (as synced), its pages and
// links, and the study guides (archived ones in a group at the end). Click a document to open it; Ctrl+click (or the side button) opens
// it in the other pane. In select mode, tick documents to make a study guide from them.
import { useMemo, useState } from "react";
import { formatSize } from "../../../core/shared/format.ts";
import { useStored } from "../../../core/client/hooks.tsx";
import { aiReadable, displayName } from "../../../shared/docs.ts";
import type { Doc, GuideInfo, Library, LibraryCourse } from "../../../shared/types.ts";
import { Chevron, Icon, type IconName } from "./Icon.tsx";
import { courseStyle } from "./CourseTag.tsx";

interface Props {
  library: Library | null;
  activeTab: string | null;
  selecting: boolean;
  selection: Set<string>;
  onSelecting: (on: boolean) => void;
  onSelect: (ids: string[], on: boolean) => void;
  onOpen: (tab: string, side: boolean) => void;
  onStudyGuide: () => void;
  onOpenFolder: () => void;
  todoCount: number;
}

const iconOf = (d: Doc): IconName =>
  d.kind === "page" ? "page" : d.type === "image" ? "image" : d.type === "video" || d.type === "audio" ? "video" : /\.pptx?$/i.test(d.name) ? "slides" : "file";

interface Folder {
  name: string;
  folders: Map<string, Folder>;
  docs: Doc[];
}

/**
 * The course's folder in the sync folder, with the Files tab's own folders at the top (instead of
 * under "Files"), and the files found elsewhere in folders named for where they were (Modules,
 * Assignments…).
 */
function fileTree(docs: Doc[]): Folder {
  const root: Folder = { name: "", folders: new Map(), docs: [] };
  for (const d of docs) {
    if (d.kind !== "file" || !d.location) continue;
    let parts = d.location.split("/").slice(1, -1);
    if (parts[0] === "Files") parts = parts.slice(1);
    let dir = root;
    for (const p of parts) {
      let next = dir.folders.get(p);
      if (!next) dir.folders.set(p, (next = { name: p, folders: new Map(), docs: [] }));
      dir = next;
    }
    dir.docs.push(d);
  }
  return root;
}

const allDocs = (f: Folder): Doc[] => [...f.docs, ...[...f.folders.values()].flatMap(allDocs)];

export function Sidebar(props: Props) {
  const { library } = props;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useStored<Record<string, boolean>>("sidebar-open", {});
  const isOpen = (k: string, dflt = false) => open[k] ?? dflt;
  const toggle = (k: string, dflt = false) => setOpen((o) => ({ ...o, [k]: !(o[k] ?? dflt) }));
  const q = query.trim().toLowerCase();

  const docsById = useMemo(() => new Map((library?.courses ?? []).flatMap((c) => c.docs.map((d) => [d.id, d] as const))), [library]);

  /** A document's row; `label`: the name to show (a module's title for it, in the module list). */
  const row = (d: Doc, depth: number, label = d.name) => {
    const tab = `doc:${d.id}`;
    const selectable = !!d.path && aiReadable(d.type);
    return (
      <div
        key={d.id + depth}
        className={`file-row lib-row ${props.activeTab === tab ? "active" : ""} ${d.path ? "" : "unsynced"}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        onClick={(e) => (props.selecting && selectable ? props.onSelect([d.id], !props.selection.has(d.id)) : props.onOpen(tab, e.ctrlKey || e.metaKey))}
        title={`${d.name}${d.size ? ` · ${formatSize(d.size)}` : ""}${d.places.length ? `\n${d.places.join("\n")}` : ""}${d.skipped ? `\nNot synced: ${d.skipped}` : ""}`}
      >
        {props.selecting && (
          <input
            type="checkbox"
            className="lib-check"
            disabled={!selectable}
            checked={props.selection.has(d.id)}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => props.onSelect([d.id], e.target.checked)}
          />
        )}
        <Icon name={iconOf(d)} className={`kind-${d.type}`} />
        <span className="file-label">{label}</span>
        {!props.selecting && (
          <span className="file-actions">
            <button
              className="file-action"
              title="Open in the other pane (or Ctrl+click)"
              onClick={(e) => {
                e.stopPropagation();
                props.onOpen(tab, true);
              }}
            >
              <Icon name="side" />
            </button>
          </span>
        )}
      </div>
    );
  };

  const folderRow = (key: string, label: string, depth: number, docs: Doc[], icon: IconName = "folder", dflt = false) => {
    const selectable = docs.filter((d) => d.path && aiReadable(d.type));
    const all = selectable.length > 0 && selectable.every((d) => props.selection.has(d.id));
    return (
      <div key={key} className="file-row folder" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => toggle(key, dflt)}>
        <Chevron open={isOpen(key, dflt)} size={10} />
        {props.selecting && (
          <input
            type="checkbox"
            className="lib-check"
            disabled={!selectable.length}
            checked={all}
            title="Select everything in it"
            onClick={(e) => e.stopPropagation()}
            onChange={(e) =>
              props.onSelect(
                selectable.map((d) => d.id),
                e.target.checked,
              )
            }
          />
        )}
        <Icon name={icon} className="kind-folder" />
        <span className="file-label">{label}</span>
        <span className="lib-count">{docs.length || ""}</span>
      </div>
    );
  };

  const renderFolder = (f: Folder, key: string, depth: number): React.ReactNode[] => [
    ...[...f.folders.values()]
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .flatMap((sub) => {
        const k = `${key}/${sub.name}`;
        return [folderRow(k, sub.name, depth, allDocs(sub)), ...(isOpen(k) ? renderFolder(sub, k, depth + 1) : [])];
      }),
    ...[...f.docs].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((d) => row(d, depth)),
  ];

  const course = (c: LibraryCourse) => {
    const key = `c${c.id}`;
    const expanded = isOpen(key, true);
    if (q) {
      const hits = c.docs.filter((d) => [d.name, ...d.titles].some((n) => n.toLowerCase().includes(q)));
      if (!hits.length) return null;
      return (
        <div key={c.id} className="lib-course">
          <div className="lib-course-head" style={courseStyle(c.color)}>
            <span className="course-dot" />
            <span className="file-label">{c.code || c.name}</span>
          </div>
          {hits.map((d) => row(d, 1, displayName(d)))}
        </div>
      );
    }
    const pages = c.docs.filter((d) => d.kind === "page");
    const tree = fileTree(c.docs);
    return (
      <div key={c.id} className="lib-course">
        <div className="lib-course-head" style={courseStyle(c.color)} onClick={() => toggle(key, true)} title={c.name}>
          <Chevron open={expanded} size={10} />
          <span className="course-dot" />
          <span className="file-label">{c.code || c.name}</span>
        </div>
        {expanded && (
          <>
            {c.modules.length > 0 && [
              folderRow(`${key}/m`, "Modules", 1, c.modules.flatMap((m) => m.items.flatMap((i) => (i.docId && docsById.get(i.docId) ? [docsById.get(i.docId)!] : [])))),
              ...(isOpen(`${key}/m`)
                ? c.modules.flatMap((m) => {
                    const k = `${key}/m/${m.id}`;
                    const docs = m.items.flatMap((i) => (i.docId && docsById.get(i.docId) ? [docsById.get(i.docId)!] : []));
                    return [
                      folderRow(k, m.name, 2, docs),
                      ...(isOpen(k)
                        ? m.items.map((it, i) => {
                            const d = it.docId ? docsById.get(it.docId) : undefined;
                            if (d) return row(d, 3 + Math.min(it.indent, 3), it.title);
                            if (it.type === "SubHeader")
                              return (
                                <div key={`${k}/${i}`} className="lib-subheader" style={{ paddingLeft: 24 + (3 + it.indent) * 14 }}>
                                  {it.title}
                                </div>
                              );
                            return (
                              <a key={`${k}/${i}`} className="file-row lib-row lib-link" style={{ paddingLeft: 10 + (3 + Math.min(it.indent, 3)) * 14 }} href={it.url} target="_blank" rel="noreferrer" title={`${it.type}: opens on ${it.type === "ExternalUrl" ? "the web" : "Canvas"}`}>
                                <Icon name={it.type === "ExternalUrl" ? "link" : "external"} className="kind-other" />
                                <span className="file-label">{it.title}</span>
                                <span className="lib-count">{it.type === "ExternalUrl" ? "" : it.type.replace("ExternalTool", "Tool")}</span>
                              </a>
                            );
                          })
                        : []),
                    ];
                  })
                : []),
            ]}
            {tree.folders.size + tree.docs.length > 0 && [folderRow(`${key}/f`, "Files", 1, allDocs(tree)), ...(isOpen(`${key}/f`) ? renderFolder(tree, `${key}/f`, 2) : [])]}
            {pages.length > 0 && [folderRow(`${key}/p`, "Pages", 1, pages, "page"), ...(isOpen(`${key}/p`) ? pages.map((d) => row(d, 2)) : [])]}
          </>
        )}
      </div>
    );
  };

  const guides = (library?.guides ?? []).filter((g) => !q || g.title.toLowerCase().includes(q));
  const current = guides.filter((g) => !g.archived);
  const archived = guides.filter((g) => g.archived);
  // A search finds archived guides too.
  const archivedOpen = !!q || isOpen("guides/archived");
  const guideRow = (g: GuideInfo, depth: number) => <GuideRow key={g.id} g={g} depth={depth} active={props.activeTab === `guide:${g.id}`} onOpen={props.onOpen} />;

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span>Library</span>
        <span className="spacer" />
        <button className="btn small ghost icon" title="Open the sync folder" onClick={props.onOpenFolder}>
          <Icon name="folder" />
        </button>
        <button
          className={`btn small ghost ${props.selecting ? "active" : ""}`}
          title="Tick documents to make a study guide from them"
          onClick={() => props.onSelecting(!props.selecting)}
        >
          Select
        </button>
      </div>
      <div className="sidebar-search">
        <input className="input small" placeholder="Find a document" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="sidebar-tree">
        <div className={`file-row lib-row lib-todo ${props.activeTab === "todo" ? "active" : ""}`} onClick={(e) => props.onOpen("todo", e.ctrlKey || e.metaKey)}>
          <Icon name="check" />
          <span className="file-label">To-do</span>
          {props.todoCount > 0 && <span className="lib-count">{props.todoCount}</span>}
        </div>
        {guides.length > 0 && (
          <>
            <div className="file-row folder" onClick={() => toggle("guides", true)} style={{ paddingLeft: 6 }}>
              <Chevron open={isOpen("guides", true)} size={10} />
              <Icon name="guide" className="kind-folder" />
              <span className="file-label">Study guides</span>
              <span className="lib-count">{current.length || ""}</span>
            </div>
            {isOpen("guides", true) && current.map((g) => guideRow(g, 1))}
            {isOpen("guides", true) && archived.length > 0 && (
              <>
                <div className="file-row folder" onClick={() => toggle("guides/archived")} style={{ paddingLeft: 20 }}>
                  <Chevron open={archivedOpen} size={10} />
                  <Icon name="archive" className="kind-folder" />
                  <span className="file-label">Archived</span>
                  <span className="lib-count">{archived.length}</span>
                </div>
                {archivedOpen && archived.map((g) => guideRow(g, 2))}
              </>
            )}
          </>
        )}
        {library?.courses.map(course)}
        {library && library.courses.length === 0 && <div className="empty-state small sidebar-empty">Nothing synced yet. Press Sync to download your courses.</div>}
      </div>
      {props.selecting && (
        <div className="sidebar-foot">
          <span className="muted small">{props.selection.size ? `${props.selection.size} selected` : "Tick documents"}</span>
          <span className="spacer" />
          {props.selection.size > 0 && (
            <button className="btn small ghost" onClick={() => props.onSelect([...props.selection], false)}>
              Clear
            </button>
          )}
          <button className="btn small primary" disabled={!props.selection.size} onClick={props.onStudyGuide}>
            Study guide…
          </button>
        </div>
      )}
    </aside>
  );
}

function GuideRow({ g, depth, active, onOpen }: { g: GuideInfo; depth: number; active: boolean; onOpen: (tab: string, side: boolean) => void }) {
  return (
    <div className={`file-row lib-row ${active ? "active" : ""}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={(e) => onOpen(`guide:${g.id}`, e.ctrlKey || e.metaKey)} title={g.title}>
      {g.state === "running" ? <span className="spinner small" /> : <Icon name="guide" className={g.state === "done" ? "kind-guide" : "kind-other"} />}
      <span className="file-label">{g.title}</span>
      {g.state === "failed" && <span className="lib-count error-text">failed</span>}
      {g.state === "paused" && <span className="lib-count">paused</span>}
    </div>
  );
}
