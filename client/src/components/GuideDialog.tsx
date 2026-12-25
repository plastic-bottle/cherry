// Starting a study guide: which documents (ticked in the library, or everything posted or assigned in
// a period), and instructions for the AI.
import { useMemo, useState } from "react";
import { formatSize } from "../../../core/shared/format.ts";
import { useEscape } from "../../../core/client/hooks.tsx";
import { DOC_KINDS, type DocKind } from "../../../shared/docKinds.ts";
import { aiReadable, displayName } from "../../../shared/docs.ts";

/** Short labels for the kind tags in the list. */
const KIND_LABEL: Record<DocKind, string> = {
  lecture: "Lecture",
  pset: "Pset",
  solutions: "Solutions",
  exam: "Review",
  recitation: "Recitation",
  reading: "Reading",
  info: "Info",
  other: "Other",
};
import { GUIDE_ASKS, type Doc, type GuideInfo, type Library, type LibraryCourse, type PublicSettings } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { periodDate } from "../lib/guidePeriod.ts";
import { CourseTag } from "./CourseTag.tsx";
import { DocView } from "./DocView.tsx";
import { Icon } from "./Icon.tsx";

interface Props {
  library: Library;
  settings: PublicSettings;
  /** Documents ticked in the library. */
  selection: string[];
  /** When writing a guide again: its documents and instructions. */
  again?: { docIds: string[]; instructions: string; title: string };
  /** The days documents are for, from the to-do list (lib/guidePeriod.ts). */
  assigned?: Map<string, number[]>;
  onClose: () => void;
  onStarted: (g: GuideInfo) => void;
}

const dayInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const shortDay = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const parseDay = (s: string, end = false) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0).getTime();
};

export function GuideDialog(props: Props) {
  const { library } = props;
  /** The document being looked at, over the dialog. */
  const [looking, setLooking] = useState<Doc | null>(null);
  useEscape(props.onClose, !looking);
  const preset = props.again?.docIds ?? props.selection;
  const [mode, setMode] = useState<"chosen" | "period">(preset.length ? "chosen" : "period");
  const [courseIds, setCourseIds] = useState<number[]>(() => {
    const fromSel = library.courses.filter((c) => c.docs.some((d) => preset.includes(d.id))).map((c) => c.id);
    return fromSel.length ? fromSel : library.courses.slice(0, 1).map((c) => c.id);
  });
  // The last two weeks and the next one (for what's assigned in it).
  const [from, setFrom] = useState(dayInput(Date.now() - 14 * 86400_000));
  const [to, setTo] = useState(dayInput(Date.now() + 7 * 86400_000));
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [asks, setAsks] = useState<string[]>(props.again ? [] : props.settings.guideAsks);
  const [note, setNote] = useState(props.again?.instructions ?? props.settings.guideNote);
  const [title, setTitle] = useState(props.again?.title ?? "");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allDocs = useMemo(() => library.courses.flatMap((c) => c.docs), [library]);
  const readable = (d: Doc) => !!d.path && aiReadable(d.type);
  /** In a period: the day each document in it is in it by (posted, or for), by id. */
  const inPeriod = useMemo(() => {
    const days = new Map<string, NonNullable<ReturnType<typeof periodDate>>>();
    if (mode !== "period") return days;
    const a = parseDay(from);
    const b = parseDay(to, true);
    for (const d of allDocs) {
      const day = courseIds.includes(d.courseId) && readable(d) ? periodDate(d, props.assigned?.get(d.id), a, b) : null;
      if (day) days.set(d.id, day);
    }
    return days;
  }, [mode, allDocs, courseIds, from, to, props.assigned]);
  const candidates = useMemo(() => {
    if (mode === "chosen") return allDocs.filter((d) => preset.includes(d.id));
    return allDocs.filter((d) => inPeriod.has(d.id)).sort((x, y) => inPeriod.get(x.id)!.at - inPeriod.get(y.id)!.at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, allDocs, inPeriod, preset.join("|")]);
  /** The day a document is listed by: in a period, the day that puts it there. */
  const dayOf = (d: Doc) => inPeriod.get(d.id)?.at ?? d.createdAt ?? d.updatedAt;
  // Narrowing the list: by kind of material, by name, and how it's ordered.
  const [kinds, setKinds] = useState<DocKind[]>([]);
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<"date" | "name" | "module">("module");
  const q = query.trim().toLowerCase();
  const kindCounts = useMemo(() => {
    const c = new Map<DocKind, number>();
    for (const d of candidates) c.set(d.docKind, (c.get(d.docKind) ?? 0) + 1);
    return c;
  }, [candidates]);
  const shown = useMemo(() => {
    const list = candidates.filter(
      (d) => (!kinds.length || kinds.includes(d.docKind)) && (!q || [d.name, ...d.titles, d.group].some((n) => n.toLowerCase().includes(q))),
    );
    const date = (d: Doc) => dayOf(d) ?? 0;
    if (order === "name") return list.sort((x, y) => displayName(x).localeCompare(displayName(y), undefined, { numeric: true }));
    if (order === "date") return list.sort((x, y) => date(x) - date(y));
    return list.sort((x, y) => x.courseId - y.courseId || x.groupOrder - y.groupOrder || x.group.localeCompare(y.group) || date(x) - date(y));
  }, [candidates, kinds, q, order]);
  // The guide uses the documents shown and ticked.
  const chosen = shown.filter((d) => readable(d) && !unticked.has(d.id));
  const totalSize = chosen.reduce((s, d) => s + d.size, 0);
  const courseOf = (id: number) => library.courses.find((c) => c.id === id);
  const tick = (ids: string[], on: boolean) =>
    setUnticked((u) => {
      const next = new Set(u);
      for (const id of ids) {
        if (on) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  const docRow = (d: Doc) => {
    const c = courseOf(d.courseId);
    const ok = readable(d);
    const day = dayOf(d);
    const posted = d.createdAt ?? d.updatedAt;
    const forDay = !!inPeriod.get(d.id)?.assigned;
    return (
      <label
        key={d.id}
        className={`guide-doc ${ok ? "" : "unreadable"}`}
        title={ok ? [d.name, ...d.places, ...(forDay && posted ? [`Posted ${shortDay(posted)}`] : [])].join("\n") : "The AI can't read this kind of file, or it isn't synced"}
      >
        <input type="checkbox" disabled={!ok} checked={ok && !unticked.has(d.id)} onChange={(e) => tick([d.id], e.target.checked)} />
        {c && courseIds.length > 1 && order !== "module" && <CourseTag code={c.code || c.name} color={c.color} />}
        <span className={`kind-tag kind-tag-${d.docKind}`}>{KIND_LABEL[d.docKind]}</span>
        <span className="file-label">{displayName(d)}</span>
        <span className="muted small">
          {order !== "module" && d.group ? `${d.group} · ` : ""}
          {day ? `${forDay ? "for " : ""}${shortDay(day)}` : ""} · {formatSize(d.size)}
        </span>
        {d.path && (
          <button
            type="button"
            className="file-action guide-look"
            title={`Look at ${displayName(d)}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setLooking(d);
            }}
          >
            <Icon name="eye" />
          </button>
        )}
      </label>
    );
  };
  const groups: Array<{ key: string; label: string; docs: Doc[] }> = [];
  if (order === "module") {
    for (const d of shown) {
      const key = `${d.courseId}:${d.group}`;
      const last = groups[groups.length - 1];
      if (last?.key === key) last.docs.push(d);
      else groups.push({ key, label: courseIds.length > 1 ? `${courseOf(d.courseId)?.code ?? ""} · ${d.group}` : d.group, docs: [d] });
    }
  }

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const g = await api.startGuide({ docIds: chosen.map((d) => d.id), instructions: note, asks, title: title.trim() || undefined });
      props.onStarted(g);
    } catch (err) {
      setError((err as Error).message);
      setStarting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={props.onClose}>
      <div className="modal guide-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{props.again ? "Write the study guide again" : "New study guide"}</h2>

        <h3>Documents</h3>
        <div className="panel-tabs guide-mode">
          <button className={`panel-tab ${mode === "chosen" ? "active" : ""}`} onClick={() => setMode("chosen")} disabled={!preset.length}>
            {props.again ? "The same documents" : `Ticked in the library (${preset.length})`}
          </button>
          <button className={`panel-tab ${mode === "period" ? "active" : ""}`} onClick={() => setMode("period")}>
            Posted in a period
          </button>
        </div>
        {mode === "period" && (
          <div className="guide-period">
            <div className="guide-courses">
              {library.courses.map((c) => (
                <label key={c.id} className={`toggle course-toggle ${courseIds.includes(c.id) ? "on" : ""}`} title={c.name}>
                  <input
                    type="checkbox"
                    checked={courseIds.includes(c.id)}
                    onChange={(e) => setCourseIds((ids) => (e.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id)))}
                  />
                  <CourseTag code={c.code || c.name} color={c.color} />
                </label>
              ))}
            </div>
            <div className="row align-center">
              <span className="muted">From</span>
              <input className="input small date-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              <span className="muted">to</span>
              <input className="input small date-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              <span className="muted small">by the date each was posted on Canvas, or is assigned for</span>
            </div>
          </div>
        )}
        {mode === "chosen" && !preset.length && <p className="muted small">Press Select in the library and tick documents, or choose a period.</p>}
        {candidates.length > 0 && (
          <div className="guide-filters">
            <div className="guide-kinds">
              <button className={`ask-chip ${kinds.length === 0 ? "on" : ""}`} onClick={() => setKinds([])}>
                All <span className="chip-count">{candidates.length}</span>
              </button>
              {DOC_KINDS.filter((k) => kindCounts.get(k.id)).map((k) => (
                <button
                  key={k.id}
                  className={`ask-chip ${kinds.includes(k.id) ? "on" : ""}`}
                  title={kinds.includes(k.id) ? "Stop showing these" : `Show only ${k.label.toLowerCase()} (click others to add them)`}
                  onClick={() => setKinds((ks) => (ks.includes(k.id) ? ks.filter((x) => x !== k.id) : [...ks, k.id]))}
                >
                  <span className={`kind-dot kind-tag-${k.id}`} />
                  {k.label} <span className="chip-count">{kindCounts.get(k.id)}</span>
                </button>
              ))}
            </div>
            <div className="row align-center guide-search">
              <input className="input small" placeholder="Filter by name or module" value={query} onChange={(e) => setQuery(e.target.value)} />
              <div className="panel-tabs" role="tablist" title="Order">
                {(["module", "date", "name"] as const).map((o) => (
                  <button key={o} className={`panel-tab ${order === o ? "active" : ""}`} onClick={() => setOrder(o)}>
                    {o === "module" ? "By module" : o === "date" ? "By date" : "By name"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="guide-docs">
          {candidates.length === 0 && <div className="muted small guide-docs-empty">{mode === "period" ? "Nothing was posted or assigned in that period." : "No documents ticked."}</div>}
          {candidates.length > 0 && shown.length === 0 && <div className="muted small guide-docs-empty">Nothing matches the filters.</div>}
          {order === "module"
            ? groups.map((g) => {
                const ids = g.docs.filter(readable).map((d) => d.id);
                const all = ids.length > 0 && ids.every((id) => !unticked.has(id));
                return (
                  <div key={g.key} className="guide-group">
                    <label className="guide-group-head">
                      <input type="checkbox" disabled={!ids.length} checked={all} onChange={(e) => tick(ids, e.target.checked)} title="Tick or untick all of them" />
                      <span className="file-label">{g.label}</span>
                      <span className="lib-count">{g.docs.length}</span>
                    </label>
                    {g.docs.map(docRow)}
                  </div>
                );
              })
            : shown.map(docRow)}
        </div>
        <div className="muted small">
          {chosen.length} document{chosen.length === 1 ? "" : "s"}, {formatSize(totalSize)}
          {shown.length < candidates.length ? ` (of ${candidates.length}; the filters hide ${candidates.length - shown.length})` : ""}.{" "}
          {chosen.length > 25 || totalSize > 80 * 1024 * 1024 ? (
            <span className="error-text">That's a lot for one guide: it will take long and cost more. Consider a shorter period.</span>
          ) : (
            "The AI reads every page, so a guide from a few lectures takes a few minutes."
          )}
        </div>

        <h3>Instructions</h3>
        <div className="guide-asks">
          {GUIDE_ASKS.map((a) => (
            <label key={a.id} className={`ask-chip ${asks.includes(a.id) ? "on" : ""}`} title={a.text}>
              <input type="checkbox" checked={asks.includes(a.id)} onChange={(e) => setAsks((x) => (e.target.checked ? [...x, a.id] : x.filter((y) => y !== a.id)))} />
              {a.label}
            </label>
          ))}
        </div>
        <textarea
          className="textarea"
          rows={3}
          placeholder="Anything else, for example: focus on the proofs; explain every step of the derivations; I struggle with the change of basis part. Kept for next time."
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && chosen.length) void start();
          }}
        />
        <label className="field guide-title-field">
          <span>Title (optional)</span>
          <input value={title} placeholder="The AI picks one" onChange={(e) => setTitle(e.target.value)} />
        </label>

        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <span className="muted small">Billed to your API key, with the model and effort in Settings.</span>
          <span className="spacer" />
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!chosen.length || starting} onClick={() => void start()} title="Ctrl+Enter in the instructions">
            {starting ? "Starting…" : "Write study guide"}
          </button>
        </div>
      </div>
      {looking && (
        <DocLook
          doc={looking}
          course={courseOf(looking.courseId)}
          syncDir={library.syncDir}
          onOpenDoc={(id) => setLooking(allDocs.find((d) => d.id === id) ?? looking)}
          onClose={() => setLooking(null)}
        />
      )}
    </div>
  );
}

/** A document shown over the dialog, to see what it is before choosing it; its links open in it too. */
function DocLook({ doc, course, syncDir, onOpenDoc, onClose }: { doc: Doc; course?: LibraryCourse; syncDir: string; onOpenDoc: (id: string) => void; onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => (e.stopPropagation(), onClose())}>
      <div className="modal doc-look" onMouseDown={(e) => e.stopPropagation()}>
        <div className="doc-look-bar">
          {course && <CourseTag code={course.code || course.name} color={course.color} title={course.name} />}
          <span className="doc-look-name">{displayName(doc)}</span>
          <span className="muted small doc-look-place">{doc.places[0]}</span>
          <span className="spacer" />
          <button className="btn ghost icon" title="Back to the study guide" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <DocView doc={doc} course={course} syncDir={syncDir} onOpenDoc={onOpenDoc} />
      </div>
    </div>
  );
}
