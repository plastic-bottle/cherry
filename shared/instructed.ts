// The to-do list's side of following the user's instructions for a course (server/ai/instructions.ts):
// the items the AI made, and the rules' decisions it changed (hiding items they listed, showing ones they
// hid). The user's own changes still win over both.
import type { InstructedState, TodoItem } from "./types.ts";

const DAY = 86400_000;

export const instructedItemId = (courseId: number, uid: string) => `i${courseId}-${uid}`;

/** The AI's items for a course as to-do items. One already past when the AI first listed it is hidden. */
export function instructedTodoItems(courseId: number, state: InstructedState): TodoItem[] {
  return state.tasks.map((t) => {
    const ends = t.due + (t.allDay ? DAY : 0);
    return {
      id: instructedItemId(courseId, t.uid),
      courseId,
      title: t.title,
      kind: t.kind,
      due: t.due,
      allDay: t.allDay,
      url: t.url ?? null,
      method: "none",
      canvas: null,
      done: null,
      hidden: ends < t.addedAt ? { by: "rule", reason: "Already past when the AI added it" } : null,
      source: "instructions",
      found: { where: t.where, quote: t.quote },
      files: t.docId ? [{ docId: t.docId, role: "file", by: "ai", why: "Found by the AI: what it's about" }] : [],
    };
  });
}

/** Applies the instructions' changes to the rules' decisions, in place. */
export function applyInstructed(items: TodoItem[], states: Record<number, InstructedState>) {
  for (const i of items) {
    if (i.courseId === null || i.source === "instructions") continue;
    const st = states[i.courseId];
    if (!st) continue;
    const hide = st.hide[i.id];
    const show = st.show[i.id];
    if (hide && !i.hidden) i.hidden = { by: "rule", reason: `Your instructions for the course: ${hide}` };
    else if (show && i.hidden?.by === "rule") {
      i.hidden = null;
      i.shownBecause = show;
    }
  }
}
