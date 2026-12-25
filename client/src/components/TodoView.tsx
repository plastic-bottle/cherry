// The to-do list: real deadlines and exams, soonest first, grouped by time. Items Canvas has a
// submission record for are checked off on their own; everything else waits for the user's tick.
import { useMemo, useState } from "react";
import { plural, timeAgo } from "../../../core/shared/format.ts";
import { Elapsed, useNow } from "../../../core/client/hooks.tsx";
import { DOC_KINDS } from "../../../shared/docKinds.ts";
import { displayName } from "../../../shared/docs.ts";
import { textWithoutLinks } from "../../../shared/html.ts";
import type { Doc, ExamProposal, LibraryCourse, TodoData, TodoItem } from "../../../shared/types.ts";
import { jobProgress, type JobView } from "../lib/jobs.ts";
import { labelColors } from "../lib/courseLabels.ts";
import { dueLabel, groupTodo, openCount, type GroupId } from "../lib/todoGroups.ts";
import { kindLabel, whenText } from "./AddItemDialog.tsx";
import { CourseTag } from "./CourseTag.tsx";
import { Chevron, Icon } from "./Icon.tsx";

interface Props {
  todo: TodoData | null;
  courses: LibraryCourse[];
  /** A library document by id. */
  docOf: (id: string) => Doc | undefined;
  /** A course's documents (for linking one to an item). */
  docsOf: (courseId: number) => Doc[];
  examJob: JobView | null;
  /** The AI looking for files that go with items. */
  linksJob: JobView | null;
  /** The AI reading course websites without a calendar feed. */
  webJob?: JobView | null;
  /** The AI following the user's instructions for courses. */
  instructionsJob?: JobView | null;
  onFindLinks: () => void;
  connected: boolean;
  synced: boolean;
  onSet: (id: string, patch: { hidden?: boolean | null; done?: boolean | null; link?: string; unlink?: string; edit?: null }) => void;
  /** Deletes an item the user added (after asking). */
  onDelete: (item: TodoItem) => void;
  onProposal: (id: string, status: ExamProposal["status"]) => void;
  onFindExams: () => void;
  onCancelJob: (jobId: string) => void;
  onAdd: () => void;
  /** Opens the item to change its title, label or date. */
  onEdit: (item: TodoItem) => void;
  onOpenDoc: (id: string, side: boolean) => void;
  onConnect: () => void;
  onSync: () => void;
}

/** What to say about how the item is handed in, and whether that's confirmed. */
function statusChip(i: TodoItem, now: number): { cls: string; text: string; title: string } | null {
  if (i.done?.by === "canvas") return { cls: "ok", text: i.canvas?.excused ? "Excused" : "Submitted on Canvas", title: i.done.detail };
  if (i.done) return { cls: "muted-chip", text: "Done", title: i.done.detail };
  if (i.source !== "assignment") return null;
  const past = i.due !== null && i.due < now;
  if (i.method === "external") {
    return {
      cls: "sev-gap",
      text: `Check ${i.tool ?? "the external tool"}`,
      title: `Handed in through ${i.tool ?? "an external tool"}, and Canvas has no record of a submission. Submit there, then tick it off yourself.`,
    };
  }
  if (i.method === "canvas") {
    if (i.canvas?.missing || past) return { cls: "sev-error", text: i.canvas?.missing ? "Missing on Canvas" : "Not submitted", title: "Canvas has no record of a submission." };
    return null;
  }
  if (i.canvas?.graded) return { cls: "muted-chip", text: "Graded on Canvas", title: "Canvas has a grade but no submission record (graded on paper or elsewhere). Tick it off yourself." };
  if (i.method === "paper" && i.kind === "assignment") return { cls: "muted-chip", text: "On paper", title: "Handed in on paper: tick it off yourself." };
  return null;
}

const KIND_BADGE: Partial<Record<TodoItem["kind"], { cls: string; text: string }>> = {
  exam: { cls: "sev-error", text: "Exam" },
  quiz: { cls: "sev-note", text: "Quiz" },
};

export function TodoView(props: Props) {
  const now = useNow(60_000);
  const { todo } = props;
  /** A Canvas course id, or "label:" and the name of a course that only comes from a website. */
  const [courseFilter, setCourseFilter] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Partial<Record<GroupId, boolean>>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const courseById = useMemo(() => new Map(props.courses.map((c) => [c.id, c])), [props.courses]);

  const labels = useMemo(() => labelColors(props.courses, (todo?.items ?? []).flatMap((i) => (i.courseLabel ? [i.courseLabel] : []))), [todo, props.courses]);
  const courseKey = (i: TodoItem) => (i.courseId !== null ? String(i.courseId) : i.courseLabel ? `label:${i.courseLabel}` : null);
  const items = useMemo(() => (todo?.items ?? []).filter((i) => courseFilter === null || courseKey(i) === courseFilter), [todo, courseFilter]);
  const groups = useMemo(() => groupTodo(items, now), [items, now]);
  const proposals = (todo?.proposals ?? []).filter((p) => courseFilter === null || String(p.courseId) === courseFilter);
  const examRunning = props.examJob?.state === "running";
  const examStatus = jobProgress(examRunning ? props.examJob : null).status;
  const open = openCount(items, now);

  if (!props.connected || !props.synced) {
    return (
      <div className="empty-state">
        {!props.connected ? (
          <>
            <p>
              <b>Connect to Canvas to get started.</b> Cherry downloads your courses' files and builds a to-do list of the deadlines that matter.
            </p>
            <p className="muted">
              You need your school's Canvas address and an access token. In Canvas, open <b>Account → Settings</b>, scroll to <b>Approved integrations</b>, and press{" "}
              <b>+ New access token</b>.
            </p>
            <button className="btn primary" onClick={props.onConnect}>
              Connect to Canvas…
            </button>
          </>
        ) : (
          <>
            <p>
              <b>Nothing synced yet.</b> Press <b>Sync</b> to download your courses: files from every tab, assignments, calendar events and announcements.
            </p>
            <button className="btn primary" onClick={props.onSync}>
              Sync now
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="todo-view">
      <div className="pane-toolbar todo-toolbar">
        <div className="panel-tabs" role="tablist">
          <button className={`panel-tab ${courseFilter === null ? "active" : ""}`} onClick={() => setCourseFilter(null)}>
            All courses
          </button>
          {props.courses.map((c) => (
            <button key={c.id} className={`panel-tab ${courseFilter === String(c.id) ? "active" : ""}`} onClick={() => setCourseFilter(String(c.id))} title={c.name}>
              <CourseTag code={c.code || c.name} color={c.color} />
            </button>
          ))}
          {[...labels].map(([label, color]) => (
            <button key={label} className={`panel-tab ${courseFilter === `label:${label}` ? "active" : ""}`} onClick={() => setCourseFilter(`label:${label}`)} title={`${label} (from its website)`}>
              <CourseTag code={label} color={color} />
            </button>
          ))}
        </div>
        <span className="spacer" />
        <span className="muted small">{plural(open, "open item")}</span>
        <button className="btn small ghost" onClick={props.onAdd} title="Add a deadline or exam by hand">
          <Icon name="plus" /> Add
        </button>
        {props.webJob?.state === "running" && (
          <button className="btn small" onClick={() => props.onCancelJob(props.webJob!.info.id)} title={`${jobProgress(props.webJob).status ?? "Reading course websites"}. Click to stop.`}>
            <span className="spinner small" /> Reading websites… <Elapsed since={props.webJob.info.startedAt} />
          </button>
        )}
        {props.instructionsJob?.state === "running" && (
          <button
            className="btn small"
            onClick={() => props.onCancelJob(props.instructionsJob!.info.id)}
            title={`${jobProgress(props.instructionsJob).status ?? "Following your course instructions"}. Click to stop.`}
          >
            <span className="spinner small" /> Following your instructions… <Elapsed since={props.instructionsJob.info.startedAt} />
          </button>
        )}
        {props.linksJob?.state === "running" ? (
          <button className="btn small" onClick={() => props.onCancelJob(props.linksJob!.info.id)} title={`${jobProgress(props.linksJob).status ?? "Finding files"}. Click to stop.`}>
            <span className="spinner small" /> Finding files… <Elapsed since={props.linksJob.info.startedAt} />
          </button>
        ) : (
          !!todo?.linksPending && (
            <button
              className="btn small"
              onClick={props.onFindLinks}
              title={`${plural(todo.linksPending, "open item")} without a file that the AI hasn't looked at yet. It reads the courses' file names and modules (not the files) and links the ones that clearly go with each item. Uses a little of your Claude plan.`}
            >
              Find files ({todo.linksPending})
            </button>
          )
        )}
        {examRunning ? (
          <button className="btn small" onClick={() => props.examJob && props.onCancelJob(props.examJob.info.id)} title={examStatus ?? "Finding exam dates"}>
            <span className="spinner small" /> Finding exam dates… <Elapsed since={props.examJob!.info.startedAt} />
          </button>
        ) : (
          <button
            className="btn small"
            onClick={props.onFindExams}
            title={`Have the AI read the syllabi, calendars, announcements and schedules${courseFilter ? " of this course" : ""} and propose exam dates for you to accept. Billed to your API key.${todo?.examsCheckedAt ? ` Last checked ${timeAgo(todo.examsCheckedAt)}.` : ""}`}
          >
            Find exam dates
          </button>
        )}
      </div>
      <div className="todo-body">
        {props.examJob?.state === "failed" && <div className="banner error"><b>Finding exam dates didn't finish:</b> {props.examJob.error}</div>}
        {props.linksJob?.state === "failed" && (
          <div className="banner error">
            <b>Finding files for the to-do list didn't finish:</b> {props.linksJob.error}
          </div>
        )}
        {todo?.linksCheckNote && props.linksJob?.state !== "running" && (
          <div className="banner warn">Checking the files the AI linked to your to-do items {todo.linksCheckNote}, so some may be wrong.</div>
        )}
        {props.examJob?.state === "done" && proposals.length === 0 && !!props.examJob.result && (
          <div className="banner info">The AI found no new exam dates.</div>
        )}
        {proposals.length > 0 && (
          <div className="proposals">
            <div className="proposals-head">
              <b>Exam dates the AI found</b> <span className="muted small">Accept the ones that are right; they join the list.</span>
              {todo?.examsCheckNote && <div className="small error-text">Checking these dates {todo.examsCheckNote}; look at each before accepting it.</div>}
            </div>
            {proposals.map((p) => {
              const c = courseById.get(p.courseId);
              return (
                <div key={p.id} className="proposal">
                  <div className="proposal-main">
                    {c && <CourseTag code={c.code || c.name} color={c.color} title={c.name} />}
                    <b>{p.title}</b>
                    <span className="muted">
                      {dueLabel({ due: p.start, allDay: p.allDay } as TodoItem, now)}
                      {p.end && !p.allDay ? `–${new Date(p.end).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : ""}
                      {p.location ? ` · ${p.location}` : ""}
                    </span>
                  </div>
                  <div className="proposal-quote">
                    <span className="muted small">{p.where}:</span> “{p.quote}”
                  </div>
                  <div className="proposal-actions">
                    <button className="btn small primary" onClick={() => props.onProposal(p.id, "accepted")}>
                      Accept
                    </button>
                    <button className="btn small ghost" onClick={() => props.onProposal(p.id, "dismissed")}>
                      Dismiss
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {groups.length === 0 && <div className="empty-state">No deadlines. Enjoy it while it lasts.</div>}
        {groups.map((g) => {
          const isOpen = openGroups[g.id] ?? !g.collapsed;
          return (
            <section key={g.id} className={`todo-group group-${g.id}`}>
              <button className="todo-group-head" onClick={() => setOpenGroups((o) => ({ ...o, [g.id]: !isOpen }))} aria-expanded={isOpen}>
                <Chevron open={isOpen} />
                <span>{g.label}</span>
                <span className="lib-count">{g.items.length}</span>
              </button>
              {isOpen &&
                g.items.map((i) => (
                  <TodoRow
                    key={i.id}
                    item={i}
                    now={now}
                    course={i.courseId !== null ? courseById.get(i.courseId) : undefined}
                    labelColor={i.courseLabel ? labels.get(i.courseLabel) : undefined}
                    expanded={expanded === i.id}
                    onExpand={() => setExpanded((e) => (e === i.id ? null : i.id))}
                    {...props}
                  />
                ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TodoRow(props: Props & { item: TodoItem; now: number; course?: LibraryCourse; labelColor?: number; expanded: boolean; onExpand: () => void }) {
  const { item: i, now, course } = props;
  const chip = statusChip(i, now);
  const badge = KIND_BADGE[i.kind];
  const canTick = !i.hidden;
  // The item's own file (not its solutions), to open with one click.
  const mainLink = i.files?.find((f) => f.role === "file" && props.docOf(f.docId)?.path) ?? i.files?.find((f) => props.docOf(f.docId)?.path);
  const mainFile = mainLink ? props.docOf(mainLink.docId) : undefined;
  // And the website its description links to (an online problem set), in the browser.
  const mainWeb = i.links?.[0];
  const description = textWithoutLinks(i.descriptionText, i.links);
  const tickTitle = i.done?.by === "canvas" ? `${i.done.detail}. Untick to keep it on your list anyway.` : i.done ? "Mark as not done" : "Mark as done";
  return (
    <div className={`todo-item ${i.done ? "done" : ""} ${i.hidden ? "hidden-item" : ""} ${props.expanded ? "expanded" : ""}`}>
      <div className="todo-line" onClick={props.onExpand}>
        <input
          type="checkbox"
          className="todo-check"
          checked={!!i.done}
          disabled={!canTick}
          title={tickTitle}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => props.onSet(i.id, { done: e.target.checked ? true : i.done?.by === "canvas" ? false : null })}
        />
        {course ? (
          <CourseTag code={course.code || course.name} color={course.color} title={course.name} />
        ) : i.courseLabel ? (
          <CourseTag code={i.courseLabel} color={props.labelColor ?? 0} title={`${i.courseLabel} (from ${i.web?.site ?? "its website"})`} />
        ) : (
          <span className="course-tag muted">Personal</span>
        )}
        {badge && <span className={`badge ${badge.cls}`}>{badge.text}</span>}
        <span className="todo-title">{i.title}</span>
        {chip && (
          <span className={`chip ${chip.cls}`} title={chip.title}>
            {chip.text}
          </span>
        )}
        {mainFile && (
          <button
            className="file-action todo-file"
            title={`Open ${displayName(mainFile)} in the other pane${i.files!.length > 1 ? ` (${i.files!.length} files: open the item for all of them)` : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenDoc(mainFile.id, true);
            }}
          >
            <Icon name="file" />
          </button>
        )}
        {mainWeb && (
          <a
            className="file-action todo-file"
            href={mainWeb.url}
            target="_blank"
            rel="noreferrer"
            title={`Open ${mainWeb.label} on ${new URL(mainWeb.url).host}${i.links!.length > 1 ? ` (${i.links!.length} links: open the item for all of them)` : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <Icon name="link" />
          </a>
        )}
        <span className={`todo-due ${!i.done && !i.hidden && i.due !== null && i.due < now && (i.source === "assignment" || (i.source === "web" && i.kind === "assignment")) ? "late" : ""}`}>{dueLabel(i, now)}</span>
        <span className="todo-actions">
          <button
            className="file-action"
            title="Change its title, label or date"
            onClick={(e) => {
              e.stopPropagation();
              props.onEdit(i);
            }}
          >
            <Icon name="pencil" />
          </button>
          {i.url ? (
            <a className="file-action" href={i.url} target="_blank" rel="noreferrer" title={i.web ? `Open on ${i.web.site}` : "Open on Canvas"} onClick={(e) => e.stopPropagation()}>
              <Icon name="external" />
            </a>
          ) : i.source === "custom" ? (
            <button
              className="file-action"
              title="Delete it"
              onClick={(e) => {
                e.stopPropagation();
                props.onDelete(i);
              }}
            >
              <Icon name="trash" />
            </button>
          ) : (
            // Its place kept, so every row's date ends at the same spot (and the buttons stay put).
            <span className="todo-action-gap" aria-hidden="true" />
          )}
          <button
            className="file-action"
            title={i.hidden ? "Show it in the list again" : "Hide it: it isn't a real deadline"}
            onClick={(e) => {
              e.stopPropagation();
              props.onSet(i.id, { hidden: !i.hidden });
            }}
          >
            <Icon name={i.hidden ? "eye" : "eyeOff"} />
          </button>
        </span>
      </div>
      {props.expanded && (
        <div className="todo-detail">
          {i.hidden && (
            <div className="muted small">
              Hidden: {i.hidden.reason}.{" "}
              <button className="link-button" onClick={() => props.onSet(i.id, { hidden: false })}>
                Show it in the list
              </button>
            </div>
          )}
          <div className="todo-facts muted small">
            {[
              i.due !== null && new Date(i.due).toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: i.allDay ? undefined : "numeric", minute: i.allDay ? undefined : "2-digit" }),
              i.points ? `${i.points} points` : null,
              i.location,
              i.web && (i.web.by === "feed" ? `From ${i.web.site}'s calendar` : `From ${i.web.site}`),
              i.source === "instructions" && "Added by the AI, following your instructions for the course",
              i.shownBecause && `On the list because of your instructions: ${i.shownBecause}`,
              i.method === "external" && `Handed in through ${i.tool}`,
              i.method === "canvas" && "Handed in on Canvas",
              i.method === "paper" && "Handed in on paper",
              i.canvas?.submittedAt && `Canvas: submitted ${new Date(i.canvas.submittedAt).toLocaleString()}${i.canvas.late ? " (late)" : ""}`,
              i.canvas?.graded && i.canvas.score !== null && `Score ${i.canvas.score}${i.points ? `/${i.points}` : ""}`,
              i.done?.by === "user" && i.done.at && `Ticked off ${timeAgo(i.done.at, now)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {i.edited && (
            <div className="muted small">
              Changed by you: {Object.keys(i.edited).filter((k) => k !== "allDay" || !("due" in i.edited!)).map((k) => (k === "kind" ? "label" : k === "due" || k === "allDay" ? "date" : k)).join(", ")} (
              {[
                i.edited.kind !== undefined && `was ${kindLabel(i.edited.kind)}`,
                i.edited.title !== undefined && `was “${i.edited.title}”`,
                (i.edited.due !== undefined || i.edited.allDay !== undefined) && `was ${whenText(i.edited.due !== undefined ? i.edited.due : i.due, i.edited.allDay ?? i.allDay)}`,
              ]
                .filter(Boolean)
                .join("; ")}
              ).{" "}
              <button className="link-button" onClick={() => props.onSet(i.id, { edit: null })}>
                Undo
              </button>
            </div>
          )}
          {i.found && (
            <div className="todo-quote">
              <span className="muted small">Found by the AI in {i.found.where}:</span> “{i.found.quote}”
            </div>
          )}
          {description && <div className="todo-desc">{description}</div>}
          {(i.courseId !== null || !!i.files?.length || !!i.links?.length) && <ItemFiles {...props} />}
          <div className="todo-detail-actions">
            <button className="btn small ghost" onClick={() => props.onEdit(i)} title="Change its title, label or date">
              <Icon name="pencil" /> Edit…
            </button>
            {i.source === "custom" && (
              <button className="btn small ghost danger-text" onClick={() => props.onDelete(i)}>
                Delete
              </button>
            )}
          </div>
          {i.source === "exam-ai" && (
            <button className="btn small ghost" onClick={() => props.onProposal(i.id.slice(1), "dismissed")} title="Remove it from the list">
              Not an exam date
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const KIND_ORDER = Object.fromEntries(DOC_KINDS.map((k, i) => [k.id, i]));

/**
 * The files that go with an item: the description's links, files found next to it in a module or
 * named like it, and ones the user linked. Each can be opened or unlinked; "Link a file…" adds one.
 * Then the other websites its description links to, opened in the browser.
 */
function ItemFiles(props: Props & { item: TodoItem }) {
  const { item: i } = props;
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const files = i.files ?? [];
  const links = i.links ?? [];
  const linked = new Set(files.map((f) => f.docId));
  const q = query.trim().toLowerCase();
  const choices =
    picking && i.courseId !== null
      ? props
          .docsOf(i.courseId)
          .filter((d) => !linked.has(d.id) && (!q || [d.name, ...d.titles, d.group].some((n) => n.toLowerCase().includes(q))))
          .sort((a, b) => (q ? 0 : KIND_ORDER[a.docKind] - KIND_ORDER[b.docKind]) || (b.createdAt ?? 0) - (a.createdAt ?? 0))
          .slice(0, 8)
      : [];
  return (
    <div className="item-files">
      {files.length + links.length > 0 && (
        <div className="todo-attachments">
          {files.map((f) => {
            const d = props.docOf(f.docId);
            return (
              <span key={f.docId} className={`file-chip ${f.by === "match" || f.by === "ai" ? "found" : ""} ${f.by === "ai" ? "by-ai" : ""}`} title={`${f.why}${d ? `
${d.name}` : ""}`}>
                <button className="file-chip-open" disabled={!d} onClick={(e) => props.onOpenDoc(f.docId, !(e.ctrlKey || e.metaKey))}>
                  <Icon name="file" /> {d ? displayName(d) : "Missing document"}
                  {f.role === "solutions" && <span className="badge ok">Solutions</span>}
                  {f.by === "ai" && <span className="ai-tag">AI</span>}
                </button>
                <button className="file-chip-x" title="Unlink it from this item" onClick={() => props.onSet(i.id, { unlink: f.docId })}>
                  <Icon name="close" size={10} />
                </button>
              </span>
            );
          })}
          {links.map((l) => (
            <span key={l.url} className="file-chip">
              <a className="file-chip-open" href={l.url} target="_blank" rel="noreferrer" title={l.url}>
                <Icon name="link" /> {l.label}
              </a>
            </span>
          ))}
        </div>
      )}
      {files.some((f) => f.by === "match" || f.by === "ai") && (
        <div className="muted small">
          Files with a dashed outline were found {files.some((f) => f.by === "ai") ? "by the AI or " : ""}by their name and module (hover for why); unlink any that don't belong.
        </div>
      )}
      {i.courseId !== null &&
        (picking ? (
          <div className="file-picker">
            <input
              className="input small"
              autoFocus
              placeholder="Find a file of this course"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setPicking(false)}
            />
            {choices.map((d) => (
              <button
                key={d.id}
                className="file-picker-row"
                onClick={() => {
                  props.onSet(i.id, { link: d.id });
                  setPicking(false);
                  setQuery("");
                }}
              >
                <span className="file-label">{displayName(d)}</span>
                <span className="muted small">{d.group}</span>
              </button>
            ))}
            {choices.length === 0 && <div className="muted small">No files match.</div>}
            <button className="btn small ghost" onClick={() => setPicking(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button className="btn small ghost link-file" onClick={() => setPicking(true)}>
            <Icon name="plus" /> Link a file…
          </button>
        ))}
    </div>
  );
}
