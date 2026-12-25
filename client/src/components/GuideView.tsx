// A study guide: its progress while the AI writes it, then the guide on a printable page (as written,
// marked as being proofread, until proofreading ends), where a reference to one of its statements ("by
// Thm 21") shows the statement.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useClickOutside } from "../../../core/client/hooks.tsx";
import { useWheelZoom, ZoomControls } from "../../../core/client/zoom.tsx";
import { formatCost, formatDuration, formatTokens, plural } from "../../../core/shared/format.ts";
import type { AgentStats } from "../../../core/shared/types.ts";
import type { Guide, GuideRecheck, GuideReview, GuideStage } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { jobProgress, type JobView } from "../lib/jobs.ts";
import { fileNameOf, guideWebPage, saveFile } from "../lib/guideExport.ts";
import { linkGuideRefs, statementContent } from "../lib/guideRefs.ts";
import { renderDiagrams, renderMarkdown } from "../lib/markdown.ts";
import { Icon } from "./Icon.tsx";
import { JobProgress } from "./JobProgress.tsx";

export type GuideAction = "pause" | "resume" | "finish" | "archive" | "unarchive" | "recheck";

interface Props {
  id: string;
  /** Changes when the guide may have changed on the server (its job ended). */
  version: number;
  /** The guide's job: its progress, and (a "partial" event) when the draft is ready to read. */
  job: JobView | null;
  onCancel: (jobId: string) => void;
  /** Pause it while it's written, go on from where it got to, finish a paused guide as it is, or archive or check again a done one. */
  onAction: (act: GuideAction) => void;
  onDeleted: () => void;
  onOpenDoc: (id: string, side: boolean) => void;
  onAgain: (g: Guide) => void;
  docExists: (id: string) => boolean;
}

/** The guide, read again whenever `version` changes. */
function useGuide(id: string, version: number | string) {
  const [guide, setGuide] = useState<Guide | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api
      .guide(id)
      .then((g) => live && (setGuide(g), setError(null)))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [id, version]);
  return { guide, error, setGuide };
}

/**
 * The guide's Markdown, rendered, with its diagrams drawn once it's on screen. With `onLinked`, its
 * references to its statements are marked (guideRefs.ts), and it's given the statements.
 */
function GuideContent({ markdown, onRendered, onLinked }: { markdown: string; onRendered?: () => void; onLinked?: (statements: HTMLElement[]) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(markdown).html, [markdown]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    ref.current.innerHTML = html;
    if (onLinked) onLinked(linkGuideRefs(ref.current));
    void renderDiagrams(ref.current).then(() => onRendered?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);
  return <div className="guide-content" ref={ref} />;
}

export function GuideView(props: Props) {
  // Read again when the job ends, and when it says the draft is ready.
  const drafts = props.job?.events.filter((e) => e.type === "partial").length ?? 0;
  const { guide, error, setGuide } = useGuide(props.id, `${props.version}:${drafts}`);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const page = useRef<HTMLElement>(null);
  const [saving, setSaving] = useState(false);
  // The page is zoomed as a browser zooms (bigger, rewrapped to the pane), keeping the reader's place.
  const [zoom, setZoom] = useState(1);
  const scroll = useRef<HTMLDivElement>(null);
  const zoomTo = useWheelZoom(scroll, zoom, setZoom);
  // The job asked to pause, until it ends.
  const [pausing, setPausing] = useState<string | null>(null);
  // The check-again job whose report was closed.
  const [closed, setClosed] = useState<string | null>(null);
  // The guide's statements, and the one a clicked reference shows.
  const statements = useRef<HTMLElement[]>([]);
  const [shown, setShown] = useState<ShownStatement | null>(null);
  const onLinked = useCallback((s: HTMLElement[]) => {
    statements.current = s;
    setShown(null);
  }, []);
  const closeShown = useCallback(() => setShown(null), []);
  const show = (ref: HTMLElement) => {
    const box = scroll.current;
    const el = statements.current[Number(ref.dataset.stmt)];
    if (!box || !el) return;
    const r = ref.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    setShown({ el, x: r.left - b.left + box.scrollLeft, top: r.top - b.top + box.scrollTop, bottom: r.bottom - b.top + box.scrollTop });
  };
  const refAt = (e: React.SyntheticEvent) => (e.target as Element).closest?.<HTMLElement>(".stmt-ref[data-stmt]");
  if (error) return <div className="empty-state">Could not open the study guide: {error}</div>;
  if (!guide) return <div className="empty-state">Loading…</div>;
  const running = guide.state === "running" && props.job?.state === "running";
  const paused = guide.state === "paused";
  // Written, and being proofread (or paused while it was): shown as written until proofreading ends.
  const draft = (guide.state === "running" || paused) && !!guide.draft && !!guide.markdown.trim();
  const readable = guide.state === "done" || draft;
  const pause = running
    ? {
        disabled: pausing === props.job!.info.id,
        onClick: () => {
          setPausing(props.job!.info.id);
          props.onAction("pause");
        },
      }
    : null;
  const notes = guide.progress?.batches && guide.progress.batches > 1 ? guide.progress.notes.length : 0;
  const kept = notes ? `Notes on ${notes} of ${guide.progress!.batches} parts are kept.` : "";
  // A check again that ended while this view was open: its report where its progress was, until closed.
  const ended = props.job?.state === "done" && (props.job.result as { rechecked?: boolean } | undefined)?.rechecked ? props.job.info.id : null;
  const report = ended && ended !== closed && guide.state === "done" && guide.recheck?.review ? guide.recheck : null;

  // One web page, with the answers still folded: the guide as drawn here (its diagrams finished first).
  const saveWebPage = async () => {
    const content = page.current?.querySelector<HTMLElement>(".guide-content");
    if (!content || !guide) return;
    setSaving(true);
    try {
      await renderDiagrams(content);
      saveFile(fileNameOf(guide.title, "html"), await guideWebPage(guide.title, content), "text/html");
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(guide.markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // No clipboard access.
    }
  };
  const rename = async () => {
    const title = editing?.trim();
    setEditing(null);
    if (!title || title === guide.title) return;
    await api.renameGuide(guide.id, title);
    setGuide({ ...guide, title });
  };

  return (
    <div className="guide-view">
      <div className="pane-toolbar">
        {readable && <ZoomControls zoom={zoom} onZoom={(z) => zoomTo(z)} onReset={() => zoomTo(1)} />}
        {editing !== null ? (
          <input
            className="input small guide-title-input"
            autoFocus
            value={editing}
            onChange={(e) => setEditing(e.target.value)}
            onBlur={() => void rename()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void rename();
              if (e.key === "Escape") setEditing(null);
            }}
          />
        ) : (
          <span className="doc-name" title="Double-click to rename" onDoubleClick={() => setEditing(guide.title)}>
            {guide.title}
          </span>
        )}
        {guide.state === "failed" && <span className="chip sev-error">Failed</span>}
        {guide.state === "cancelled" && <span className="chip muted-chip">Cancelled</span>}
        {paused && <span className="chip muted-chip">Paused</span>}
        <span className="spacer" />
        {guide.state === "done" && (
          <>
            <a className="btn small ghost" href={`/?print=${encodeURIComponent(guide.id)}`} target="_blank" rel="noreferrer" title="Opens the guide on its own, to print it or save it as a PDF">
              Print or save as PDF
            </a>
            <button className="btn small ghost" disabled={saving} onClick={() => void saveWebPage()} title="One file that opens in any browser, offline, with the answers still folded">
              {saving ? "Saving…" : "Save as web page"}
            </button>
            <button className="btn small ghost" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy Markdown"}
            </button>
            <button className="btn small ghost" onClick={() => props.onAction("recheck")}>
              Check again
            </button>
            <button className="btn small ghost" onClick={() => props.onAction(guide.archived ? "unarchive" : "archive")}>
              {guide.archived ? "Unarchive" : "Archive"}
            </button>
          </>
        )}
        {guide.state !== "running" && (
          <button
            className="btn small ghost danger-text"
            onClick={async () => {
              if (!window.confirm(`Delete "${guide.title}"? This can't be undone.`)) return;
              await api.deleteGuide(guide.id);
              props.onDeleted();
            }}
          >
            Delete…
          </button>
        )}
      </div>
      {draft && (
        <div className="guide-draft-bar">
          {paused ? (
            <span>Proofreading is paused, so the guide may still change.</span>
          ) : (
            <>
              <span className="spinner small" />
              <span>Being proofread against the sources, so it may still change.</span>
              <span className="muted small guide-draft-status">{jobProgress(props.job).status}</span>
            </>
          )}
          <span className="spacer" />
          {paused && (
            <button className="btn small primary" onClick={() => props.onAction("resume")}>
              Resume
            </button>
          )}
          {pause && (
            <button className="btn small ghost" {...pause}>
              Pause
            </button>
          )}
          {(running || paused) && (
            <button
              className="btn small ghost"
              onClick={() => (paused ? props.onAction("finish") : props.onCancel(props.job!.info.id))}
              title="Keep the guide as it is now"
            >
              Stop proofreading
            </button>
          )}
        </div>
      )}
      {report && (
        <div className="guide-draft-bar guide-recheck-bar">
          <RecheckNote recheck={report} />
          <button className="btn ghost icon" aria-label="Close" onClick={() => setClosed(ended)}>
            <Icon name="close" />
          </button>
        </div>
      )}
      <div
        className="guide-scroll"
        ref={scroll}
        onClick={(e) => {
          const ref = refAt(e);
          // Not when the click ends selecting part of the reference; in a summary, not opening its answer.
          if (!ref || document.getSelection()?.isCollapsed === false) return;
          e.preventDefault();
          show(ref);
        }}
        onKeyDown={(e) => {
          const ref = refAt(e);
          if (ref && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            show(ref);
          }
        }}
      >
        {guide.state === "running" && !draft && (
          <div className="guide-status">
            {props.job ? (
              <JobProgress job={props.job} onCancel={running ? () => props.onCancel(props.job!.info.id) : undefined} pause={pause ?? undefined} />
            ) : (
              <div className="banner info">The AI is writing this guide…</div>
            )}
            <Sources guide={guide} {...props} />
          </div>
        )}
        {paused && !draft && (
          <div className="guide-status">
            <div className="banner info">
              <b>Paused.</b> {kept}
            </div>
            <button className="btn primary" onClick={() => props.onAction("resume")}>
              Resume
            </button>
            <Sources guide={guide} {...props} />
          </div>
        )}
        {(guide.state === "failed" || guide.state === "cancelled") && (
          <div className="guide-status">
            {guide.state === "failed" ? (
              <div className="banner error">
                <b>The guide wasn't finished:</b> {guide.error} {kept}
              </div>
            ) : (
              <div className="banner info">You cancelled this guide.</div>
            )}
            <div className="guide-status-actions">
              {guide.state === "failed" && notes > 0 && (
                <button className="btn primary" onClick={() => props.onAction("resume")}>
                  Resume
                </button>
              )}
              <button className={`btn ${guide.state === "failed" && notes > 0 ? "" : "primary"}`} onClick={() => props.onAgain(guide)}>
                Write it again
              </button>
            </div>
            <Sources guide={guide} {...props} />
          </div>
        )}
        {readable && (
          <article className="guide-page light-theme" ref={page} style={zoom === 1 ? undefined : { zoom }}>
            <GuideContent markdown={guide.markdown} onLinked={onLinked} />
          </article>
        )}
        {shown && <StatementPopup shown={shown} zoom={zoom} scroll={scroll} onClose={closeShown} />}
        {guide.state === "done" && (
          <>
            <div className="guide-meta">
              <Sources guide={guide} {...props} />
              <div className="muted small">
                Written by {guide.model} on {new Date(guide.createdAt).toLocaleString()}
                {guide.stats ? ` in ${formatDuration(guide.stats.durationMs)}, ${formatTokens(guide.stats.outputTokens)} output tokens${costOf(guide.stats)}` : ""}. Check
                anything important against the sources.
              </div>
              {guide.review && <ReviewNote review={guide.review} />}
              {guide.recheck?.review && <RecheckNote recheck={guide.recheck} />}
              {guide.stages?.length || guide.recheck?.stages?.length ? <StageTimes stages={guide.stages ?? []} again={guide.recheck?.stages} /> : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** A statement a reference shows, and where the reference is in the guide's scrolling view. */
interface ShownStatement {
  el: HTMLElement;
  x: number;
  top: number;
  bottom: number;
}

/**
 * A guide's statement, by the reference that shows it (scrolling with it): under it, or over it when
 * there's no room below, kept inside the view sideways. Its own references show theirs in its place;
 * Escape or a click outside closes it.
 */
function StatementPopup({ shown, zoom, scroll, onClose }: { shown: ShownStatement; zoom: number; scroll: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const ref = useClickOutside(true, onClose);
  const body = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    body.current?.replaceChildren(statementContent(shown.el));
    const el = ref.current;
    const box = scroll.current;
    if (!el || !box) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(box.scrollLeft + 8, Math.min(shown.x - 24, box.scrollLeft + box.clientWidth - w - 8));
    const below = shown.bottom + 6;
    const above = shown.top - 6 - h;
    const top = below + h > box.scrollTop + box.clientHeight && above > box.scrollTop ? above : below;
    setPlace({ left, top });
  }, [shown, zoom, ref, scroll]);
  return (
    <div ref={ref} className="stmt-pop guide-stmt-pop light-theme" style={place ?? { left: shown.x, top: shown.bottom + 6, visibility: "hidden" }}>
      <div className="guide-content" ref={body} style={zoom === 1 ? undefined : { zoom }} />
    </div>
  );
}

/** What the AI's proofreading passes fixed, what checking each pass's fixes changed, and how it ended. */
function ReviewNote({ review, label = "Proofread against the sources" }: { review: GuideReview; label?: string }) {
  if (!review.passes) return null; // Saved by a build from before passes.
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : /[sx]$/.test(word) ? "es" : "s"}`;
  const { passes } = review;
  const fixes = passes.reduce((n, p) => n + (p.fixes.length || p.edits), 0);
  const ending = review.stopped
    ? `; didn't finish (${review.stopped})`
    : review.capped
      ? `; still finding things to fix after ${plural(passes.length, "pass")}`
      : "";
  if (!fixes)
    return (
      <div className="muted small">
        {label}: {review.stopped ? `didn't finish (${review.stopped})` : "nothing needed fixing"}.
      </div>
    );
  const list = (items: string[]) =>
    items.length > 0 && (
      <ul>
        {items.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ul>
    );
  return (
    <details className="guide-review muted small">
      <summary>
        {label}: {plural(fixes, "fix")}
        {ending}
      </summary>
      {passes.map((p, i) => {
        const one = (p.fixes.length || p.edits) === 1;
        return (
          <section key={i}>
            {passes.length > 1 && <h4>{p.edits ? `Pass ${i + 1}` : `Pass ${i + 1} found nothing to fix.`}</h4>}
            {list(p.fixes)}
            {p.checked?.corrections.length ? (
              <>
                <p>Checking {one ? "it" : "them"} against the sources then changed:</p>
                {list(p.checked.corrections)}
              </>
            ) : p.checked ? (
              <p>{one ? "It was" : "Each was"} then checked against the sources.</p>
            ) : null}
          </section>
        );
      })}
    </details>
  );
}

/** ", about $1.20", when it's known. */
const costOf = (stats: AgentStats) => (stats.costUsd === undefined ? "" : `, about ${formatCost(stats.costUsd)}`);

/** How the last check again went: what it fixed, when, at what cost, and the sources it couldn't check against. */
function RecheckNote({ recheck }: { recheck: GuideRecheck }) {
  if (!recheck.review) return null;
  const cost = recheck.stats ? ` in ${formatDuration(recheck.stats.durationMs)}, ${formatTokens(recheck.stats.outputTokens)} output tokens${costOf(recheck.stats)}` : "";
  return (
    <div className="guide-recheck">
      <ReviewNote review={recheck.review} label={`Checked again on ${new Date(recheck.at).toLocaleString()}${cost}`} />
      {recheck.unread?.length ? <div className="muted small">Couldn't check against every source: {recheck.unread.join(" ")}</div> : null}
    </div>
  );
}

/**
 * How long each stage of writing the guide took, and how much of it went to writing out rather than
 * reading and thinking; then the same for the last check again.
 */
function StageTimes({ stages, again }: { stages: GuideStage[]; again?: GuideStage[] }) {
  const rows = (list: GuideStage[]) => {
    const passes = Math.max(0, ...list.map((s) => s.pass ?? 0));
    const name = (s: GuideStage) => {
      const pass = passes > 1 && s.pass ? `, pass ${s.pass}` : "";
      if (s.step === "notes") return `Taking notes, ${plural(s.conversations, "part")}`;
      if (s.step === "write") return "Writing";
      return s.step === "proofread" ? `Proofreading${pass}` : `Checking the fixes${pass}`;
    };
    return list.map((s, i) => (
      <tr key={i}>
        <th scope="row">{s.cut ? `${name(s)}, stopped partway` : name(s)}</th>
        <td>{formatDuration(s.ms)}</td>
        <td>{s.busyMs ? `${Math.round((100 * s.writingMs) / s.busyMs)}%` : "–"}</td>
        <td>{formatTokens(s.outputTokens)}</td>
      </tr>
    ));
  };
  return (
    <details className="guide-review guide-stages muted small">
      <summary>Time by stage</summary>
      <table>
        <thead>
          <tr>
            <th />
            <th>Time</th>
            <th title="The share of the time spent writing out the notes, the guide or the edits; the rest went to reading and thinking">Writing out</th>
            <th>Output tokens</th>
          </tr>
        </thead>
        <tbody>{rows(stages)}</tbody>
        {again?.length ? (
          <tbody>
            <tr>
              <th scope="rowgroup" colSpan={4}>
                Checked again
              </th>
            </tr>
            {rows(again)}
          </tbody>
        ) : null}
      </table>
    </details>
  );
}

function Sources({ guide, onOpenDoc, docExists }: { guide: Guide } & Pick<Props, "onOpenDoc" | "docExists">) {
  return (
    <div className="guide-sources">
      <div className="muted small">
        Made from {guide.docs.length} document{guide.docs.length === 1 ? "" : "s"}
        {guide.instructions ? " with your instructions:" : ":"}
      </div>
      {guide.instructions && <div className="guide-instructions">{guide.instructions}</div>}
      <div className="todo-attachments">
        {guide.docs.map((d) => (
          <button key={d.id} className="btn small" disabled={!docExists(d.id)} onClick={() => onOpenDoc(d.id, true)} title="Open it in the other pane">
            <Icon name="file" /> {d.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The guide on its own (/?print=<id>), for the browser's Print or Save as PDF. */
export function PrintGuide({ id }: { id: string }) {
  const { guide, error } = useGuide(id, 0);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (guide) document.title = guide.title;
  }, [guide]);
  useEffect(() => {
    if (ready) window.setTimeout(() => window.print(), 300);
  }, [ready]);
  if (error) return <div className="fatal">Could not open the study guide: {error}</div>;
  if (!guide) return <div className="fatal muted">Loading…</div>;
  return (
    <div className="print-root light-theme">
      <article className="guide-page">
        <GuideContent markdown={guide.markdown} onRendered={() => setReady(true)} />
      </article>
    </div>
  );
}
