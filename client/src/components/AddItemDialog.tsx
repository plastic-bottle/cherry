// Adding an item to the to-do list, or changing one: its title, its label (deadline, quiz, exam,
// event) and its date. Changes to an item from Canvas are kept as the user's own, over Canvas's
// values, and can be undone. An item the user added can be deleted here too.
import { useEffect, useState } from "react";
import { useEscape } from "../../../core/client/hooks.tsx";
import type { CustomItem, ItemFields, LibraryCourse, TodoItem, TodoKind } from "../../../shared/types.ts";
import { api } from "../api.ts";

export const KIND_OPTIONS: Array<{ id: TodoKind; label: string }> = [
  { id: "assignment", label: "Deadline" },
  { id: "quiz", label: "Quiz" },
  { id: "exam", label: "Exam" },
  { id: "event", label: "Event" },
];
export const kindLabel = (k: TodoKind) => KIND_OPTIONS.find((o) => o.id === k)?.label ?? k;

const pad = (n: number) => String(n).padStart(2, "0");
const dayInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const timeInput = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** "Fri, Nov 6, 11:59 PM", "Nov 6" (all day), "no date". */
export function whenText(due: number | null | undefined, allDay?: boolean) {
  if (due == null) return "no date";
  return new Date(due).toLocaleString(undefined, allDay ? { weekday: "short", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

interface Props {
  courses: LibraryCourse[];
  /** The item to change; none: a new item. */
  item?: TodoItem;
  onClose: () => void;
  onAdd?: (item: Omit<CustomItem, "id">) => Promise<void>;
  /** Saves the fields that differ from the item's original ones; null: back to the original. */
  onEdit?: (edit: Partial<ItemFields> | null) => Promise<void>;
  /** For an item the user added: deletes it (after asking); whether it was deleted. */
  onDelete?: () => Promise<boolean>;
}

export function AddItemDialog({ courses, item, onClose, onAdd, onEdit, onDelete }: Props) {
  useEscape(onClose);
  // The item as it was before the user's changes (Canvas's values, or as added).
  const original: ItemFields | null = item
    ? {
        title: item.edited?.title ?? item.title,
        kind: item.edited?.kind ?? item.kind,
        due: item.edited?.due !== undefined ? item.edited.due : item.due,
        allDay: item.edited?.allDay ?? !!item.allDay,
      }
    : null;
  const [title, setTitle] = useState(item?.title ?? "");
  const [kind, setKind] = useState<TodoKind>(item?.kind ?? "assignment");
  // A Canvas course's id, "label:" and the name of a course that only has a website ("label:1.234"), or "" for none.
  const [courseId, setCourseId] = useState<string>(item ? String(item.courseId ?? "") : "");
  // The courses that only have a website, to add an item to one.
  const [siteCourses, setSiteCourses] = useState<string[]>([]);
  useEffect(() => {
    if (item) return;
    api
      .websites()
      .then((list) => setSiteCourses([...new Set(list.filter((w) => w.source.courseId === null).map((w) => w.source.courseName))].sort((a, b) => a.localeCompare(b))))
      .catch(() => undefined);
  }, [item]);
  const [date, setDate] = useState(item?.due != null ? dayInput(item.due) : "");
  const [time, setTime] = useState(item?.due != null ? (item.allDay ? "" : timeInput(item.due)) : "23:59");
  const [error, setError] = useState<string | null>(null);
  const course = item?.courseId != null ? courses.find((c) => c.id === item.courseId) : undefined;
  const fromCanvas = item && item.source !== "custom";

  const save = async () => {
    if (!title.trim()) return setError("Give it a title.");
    let due: number | null = null;
    if (date) {
      const [y, m, d] = date.split("-").map(Number);
      const [hh, mm] = time ? time.split(":").map(Number) : [0, 0];
      due = new Date(y, m - 1, d, hh, mm).getTime();
    }
    const fields: ItemFields = { title: title.trim(), kind, due, allDay: !!date && !time };
    try {
      if (!item) {
        const label = courseId.startsWith("label:") ? courseId.slice(6) : null;
        await onAdd!({ ...fields, courseId: courseId && !label ? Number(courseId) : null, ...(label ? { courseLabel: label } : {}) });
      } else {
        // Only what differs from the original is the user's change.
        const edit: Partial<ItemFields> = {};
        if (fields.title !== original!.title) edit.title = fields.title;
        if (fields.kind !== original!.kind) edit.kind = fields.kind;
        if (fields.due !== original!.due) edit.due = fields.due;
        if (fields.due !== null && fields.allDay !== original!.allDay) edit.allDay = fields.allDay;
        await onEdit!(Object.keys(edit).length ? edit : null);
      }
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const undo = async () => {
    try {
      await onEdit!(null);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal add-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{item ? "Change this item" : "Add to the to-do list"}</h2>
        <label className="field">
          <span>Title</span>
          <input autoFocus value={title} placeholder="Midterm 2, Project proposal…" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
        </label>
        <div className="row">
          <label className="field">
            <span>Label</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as TodoKind)}>
              {KIND_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Course</span>
            {item ? (
              <input value={course ? course.code || course.name : (item.courseLabel ?? "None")} disabled />
            ) : (
              <select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                <option value="">None</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code || c.name}
                  </option>
                ))}
                {siteCourses.map((name) => (
                  <option key={name} value={`label:${name}`}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>Date (empty: no date)</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Time (empty: all day)</span>
            <input type="time" value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        {fromCanvas && item?.edited && original && (
          <p className="muted small edit-original">
            {item.source === "exam-ai" ? "As found" : "On Canvas"}: {kindLabel(original.kind)} “{original.title}”, {whenText(original.due, original.allDay)}.
          </p>
        )}
        {fromCanvas && !item?.edited && <p className="muted small edit-original">Your changes are kept over Canvas's, even when Canvas changes the item; you can undo them here.</p>}
        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          {onDelete && (
            <button className="btn ghost danger-text" onClick={() => void onDelete().then((gone) => gone && onClose())}>
              Delete
            </button>
          )}
          {item?.edited && (
            <button className="btn ghost" onClick={() => void undo()} title="Back to the original title, label and date">
              Undo my changes
            </button>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void save()}>
            {item ? "Save" : "Add"}
          </button>
        </div>
      </div>
    </div>
  );
}
