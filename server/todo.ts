import crypto from "node:crypto";
import { BadRequestError, NotFoundError } from "../core/server/http.ts";
import { checkNote } from "../shared/aiCheck.ts";
import { buildTodo } from "../shared/todoRules.ts";
import type { CustomItem, ExamProposal, ItemFields, TodoData, TodoKind, TodoOverride } from "../shared/types.ts";
import { getSettings } from "./settings.ts";
import { pendingLinks } from "./ai/links.ts";
import { readAiLinks, readExamState, readSnapshots, readTodoState, writeExamState, writeTodoState } from "./store.ts";
import { webItemsForTodo } from "./web/websites.ts";
import { instructedForTodo } from "./ai/instructions.ts";

export function todoData(): TodoData {
  const state = readTodoState();
  const exams = readExamState();
  const links = readAiLinks();
  const snapshots = readSnapshots(getSettings().courseIds);
  const ids = new Set(snapshots.map((s) => s.course.id));
  const all = buildTodo({ snapshots, overrides: state.overrides, custom: state.custom, proposals: exams.proposals, aiLinks: links.links, web: webItemsForTodo(), instructed: instructedForTodo() });
  return {
    items: all.filter((i) => i.courseId === null || ids.has(i.courseId)),
    proposals: exams.proposals.filter((p) => p.status === "proposed" && ids.has(p.courseId)),
    examsCheckedAt: exams.checkedAt,
    linksPending: pendingLinks(Date.now(), { snapshots, items: all }).pending.length,
    examsCheckNote: checkNote(exams.check),
    linksCheckNote: checkNote(links.check),
  };
}

/** Hides or shows an item, or marks it done or not; null clears the change (back to the rules and Canvas). */
export const TODO_KINDS: TodoKind[] = ["assignment", "quiz", "exam", "event"];

/** Checks the user's changes to an item's fields; null (or nothing changed): back to the original. */
export function validEdit(raw: unknown): Partial<ItemFields> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new BadRequestError("Expected the item's new fields.");
  const e = raw as Record<string, unknown>;
  const out: Partial<ItemFields> = {};
  if (e.title !== undefined) {
    if (typeof e.title !== "string" || !e.title.trim()) throw new BadRequestError("Give the item a title.");
    out.title = e.title.trim().slice(0, 200);
  }
  if (e.kind !== undefined) {
    if (!TODO_KINDS.includes(e.kind as TodoKind)) throw new BadRequestError("Unknown label.");
    out.kind = e.kind as TodoKind;
  }
  if (e.due !== undefined) {
    if (e.due !== null && (typeof e.due !== "number" || !Number.isFinite(e.due))) throw new BadRequestError("Invalid date.");
    out.due = e.due as number | null;
  }
  if (e.allDay !== undefined) {
    if (typeof e.allDay !== "boolean") throw new BadRequestError("Invalid time.");
    out.allDay = e.allDay;
  }
  return Object.keys(out).length ? out : null;
}

/** A course file ("f7071317") or page ("p39985:recitation-section-7"), as the library names them. */
const isDocId = (v: unknown) => typeof v === "string" && /^[fp][\w:.~-]{1,200}$/.test(v);

export function setOverride(id: string, patch: { hidden?: boolean | null; done?: boolean | null; link?: string; unlink?: string; edit?: Partial<ItemFields> | null }) {
  if (!/^[aexcwi][\w:-]+$/.test(id)) throw new BadRequestError("No such item.");
  for (const d of [patch.link, patch.unlink]) if (d !== undefined && !isDocId(d)) throw new BadRequestError("Expected a document to link or unlink.");
  const state = readTodoState();
  const o: TodoOverride = { ...state.overrides[id] };
  if (patch.hidden !== undefined) {
    if (patch.hidden === null) delete o.hidden;
    else o.hidden = patch.hidden;
  }
  if (patch.done !== undefined) {
    if (patch.done === null) {
      delete o.done;
      delete o.doneAt;
    } else {
      o.done = patch.done;
      o.doneAt = patch.done ? Date.now() : undefined;
    }
  }
  // Linking a document undoes removing it, and the other way round.
  if (patch.link) {
    o.removeFiles = o.removeFiles?.filter((d) => d !== patch.link);
    o.addFiles = [...new Set([...(o.addFiles ?? []), patch.link])];
  }
  if (patch.unlink) {
    o.addFiles = o.addFiles?.filter((d) => d !== patch.unlink);
    o.removeFiles = [...new Set([...(o.removeFiles ?? []), patch.unlink])];
  }
  for (const k of ["addFiles", "removeFiles"] as const) if (o[k] && !o[k]!.length) delete o[k];
  // The item's new fields replace any earlier change; null goes back to the original.
  if (patch.edit !== undefined) {
    if (patch.edit) o.edit = patch.edit;
    else delete o.edit;
  }
  if (Object.keys(o).length) state.overrides[id] = o;
  else delete state.overrides[id];
  writeTodoState(state);
}

export function addCustom(raw: Partial<CustomItem>): CustomItem {
  const title = String(raw.title ?? "").trim().slice(0, 200);
  if (!title) throw new BadRequestError("Give the item a title.");
  const due = raw.due ?? null;
  if (due !== null && (typeof due !== "number" || !Number.isFinite(due))) throw new BadRequestError("Invalid date.");
  const courseId = Number.isInteger(raw.courseId) ? raw.courseId! : null;
  const courseLabel = courseId === null && typeof raw.courseLabel === "string" ? raw.courseLabel.trim().slice(0, 40) : "";
  const item: CustomItem = {
    id: crypto.randomBytes(5).toString("hex"),
    courseId,
    ...(courseLabel ? { courseLabel } : {}),
    title,
    kind: TODO_KINDS.includes(raw.kind as TodoKind) ? raw.kind! : "assignment",
    due,
    allDay: due !== null && !!raw.allDay,
  };
  const state = readTodoState();
  state.custom.push(item);
  writeTodoState(state);
  return item;
}

export function deleteCustom(id: string) {
  const state = readTodoState();
  state.custom = state.custom.filter((c) => c.id !== id);
  delete state.overrides[`c${id}`];
  writeTodoState(state);
}

export function setProposalStatus(id: string, status: ExamProposal["status"]) {
  if (!["proposed", "accepted", "dismissed"].includes(status)) throw new BadRequestError("Unknown status.");
  const state = readExamState();
  const p = state.proposals.find((x) => x.id === id);
  if (!p) throw new NotFoundError("No such exam date.");
  p.status = status;
  writeExamState(state);
}
