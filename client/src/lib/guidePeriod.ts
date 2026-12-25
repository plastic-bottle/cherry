// Which documents a study guide's period takes: those posted on Canvas in it, and those the to-do list
// has for a day in it (a reading posted at the start of term, for the day it's read).
import type { Doc, TodoItem } from "../../../shared/types.ts";

/** The days each document is for: the dates of the to-do items it goes with, by document id. */
export function assignedDates(items: TodoItem[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const i of items) {
    if (i.due === null) continue;
    for (const f of i.files ?? []) out.set(f.docId, [...(out.get(f.docId) ?? []), i.due]);
  }
  return out;
}

/** The day that puts `doc` in the period from `a` to `b`: the day it was posted, or else the first day in it that it's for; null: not in it. */
export function periodDate(doc: Pick<Doc, "createdAt" | "updatedAt">, assigned: number[] | undefined, a: number, b: number): { at: number; assigned: boolean } | null {
  const posted = doc.createdAt ?? doc.updatedAt;
  if (posted !== null && posted >= a && posted <= b) return { at: posted, assigned: false };
  const at = Math.min(...(assigned ?? []).filter((t) => t >= a && t <= b));
  return Number.isFinite(at) ? { at, assigned: true } : null;
}
