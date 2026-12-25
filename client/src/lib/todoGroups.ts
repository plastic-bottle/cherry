// Grouping to-do items by time: Overdue, Today, Tomorrow, This week, Next week, Later, No due date,
// then the collapsed groups (Past events, Done, Hidden).
import type { TodoItem } from "../../../shared/types.ts";

export type GroupId = "overdue" | "today" | "tomorrow" | "week" | "nextweek" | "later" | "undated" | "past" | "earlier" | "done" | "hidden";

export interface Group {
  id: GroupId;
  label: string;
  /** Collapsed at first. */
  collapsed: boolean;
  items: TodoItem[];
}

const LABELS: Record<GroupId, string> = {
  overdue: "Overdue",
  today: "Today",
  tomorrow: "Tomorrow",
  week: "This week",
  nextweek: "Next week",
  later: "Later",
  undated: "No due date",
  past: "Past exams and events",
  earlier: "Overdue for more than three weeks",
  done: "Done",
  hidden: "Hidden",
};

const COLLAPSED = new Set<GroupId>(["past", "earlier", "done", "hidden"]);
const DAY = 86400_000;

function startOfDay(t: number) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Monday 00:00 of the week after `t`'s. */
function startOfNextWeek(t: number) {
  const d = new Date(startOfDay(t));
  const daysToMonday = (8 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + daysToMonday);
  return d.getTime();
}

export function groupOf(i: TodoItem, now: number): GroupId {
  if (i.hidden) return "hidden";
  if (i.done) return "done";
  if (i.due === null) return "undated";
  const today = startOfDay(now);
  const isEvent = i.kind === "exam" || i.kind === "event";
  const end = i.end ?? (i.allDay ? i.due + DAY : i.due);
  if (end < now) {
    if (isEvent && i.source !== "assignment") return "past";
    return now - i.due > 21 * DAY ? "earlier" : "overdue";
  }
  if (i.due < today + DAY) return "today";
  if (i.due < today + 2 * DAY) return "tomorrow";
  const nextWeek = startOfNextWeek(now);
  if (i.due < nextWeek) return "week";
  if (i.due < nextWeek + 7 * DAY) return "nextweek";
  return "later";
}

const OPEN = new Set<GroupId>(["overdue", "today", "tomorrow", "week", "nextweek", "later"]);

/** How many items still need doing (overdue by up to three weeks, or upcoming). */
export const openCount = (items: TodoItem[], now: number) => items.filter((i) => OPEN.has(groupOf(i, now))).length;

export function groupTodo(items: TodoItem[], now: number): Group[] {
  const order: GroupId[] = ["overdue", "today", "tomorrow", "week", "nextweek", "later", "undated", "earlier", "past", "done", "hidden"];
  const by = new Map<GroupId, TodoItem[]>(order.map((g) => [g, []]));
  for (const i of items) by.get(groupOf(i, now))!.push(i);
  const time = (i: TodoItem) => i.due ?? Infinity;
  return order
    .map((id) => {
      const list = by.get(id)!;
      // Done and past: most recent first. Otherwise soonest first.
      if (id === "done" || id === "past" || id === "earlier") list.sort((a, b) => (b.due ?? 0) - (a.due ?? 0));
      else list.sort((a, b) => time(a) - time(b) || a.title.localeCompare(b.title));
      return { id, label: LABELS[id], collapsed: COLLAPSED.has(id), items: list };
    })
    .filter((g) => g.items.length > 0);
}

/** "Today 5:00 PM", "Tomorrow 11:59 PM", "Thu, Oct 16 11:59 PM", "Oct 16" (all-day). */
export function dueLabel(i: TodoItem, now: number): string {
  if (i.due === null) return "";
  const d = new Date(i.due);
  const today = startOfDay(now);
  const time = i.allDay ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day =
    i.due >= today && i.due < today + DAY
      ? "Today"
      : i.due >= today + DAY && i.due < today + 2 * DAY
        ? "Tomorrow"
        : i.due >= today - DAY && i.due < today
          ? "Yesterday"
          : d.toLocaleDateString(undefined, {
              weekday: Math.abs(i.due - now) < 7 * DAY ? "short" : undefined,
              month: "short",
              day: "numeric",
              year: new Date(now).getFullYear() === d.getFullYear() ? undefined : "numeric",
            });
  return time ? `${day} ${time}` : day;
}
