// Side-by-side panes, each with its own tabs: the to-do list, documents, study guides, the sync report.
// Tab keys: "todo", "sync", "doc:<doc id>", "guide:<guide id>".

export interface PaneState {
  id: string;
  tabs: string[];
  active: string | null;
  /** Relative width. */
  size: number;
}

export interface Layout {
  panes: PaneState[];
  /** The pane documents open in. */
  focused: string;
}

export const MAX_PANES = 4;

export const initialLayout = (): Layout => ({ panes: [{ id: "p1", tabs: ["todo"], active: "todo", size: 1 }], focused: "p1" });

const newId = () => `p${Math.random().toString(36).slice(2, 8)}`;

function prune(l: Layout): Layout {
  let panes = l.panes.filter((p) => p.tabs.length > 0);
  if (!panes.length) panes = [{ id: l.panes[0]?.id ?? "p1", tabs: [], active: null, size: 1 }];
  panes = panes.map((p) => ({ ...p, active: p.active && p.tabs.includes(p.active) ? p.active : (p.tabs[0] ?? null) }));
  const focused = panes.some((p) => p.id === l.focused) ? l.focused : panes[0].id;
  return { panes, focused };
}

const withTab = (p: PaneState, tab: string): PaneState => {
  if (p.tabs.includes(tab)) return { ...p, active: tab };
  const at = p.active ? p.tabs.indexOf(p.active) + 1 : p.tabs.length;
  return { ...p, tabs: [...p.tabs.slice(0, at), tab, ...p.tabs.slice(at)], active: tab };
};

const withoutTab = (p: PaneState, tab: string): PaneState => {
  if (!p.tabs.includes(tab)) return p;
  const i = p.tabs.indexOf(tab);
  const tabs = p.tabs.filter((t) => t !== tab);
  return { ...p, tabs, active: p.active === tab ? (tabs[Math.min(i, tabs.length - 1)] ?? null) : p.active };
};

/**
 * Opens a tab in the focused pane (or shows it where it's already open). `side`: in the pane next to
 * the focused one instead, making one if there's only one pane.
 */
export function openTab(l: Layout, tab: string, side = false): Layout {
  const where = l.panes.find((p) => p.tabs.includes(tab));
  if (where && !side) return { panes: l.panes.map((p) => (p.id === where.id ? { ...p, active: tab } : p)), focused: where.id };
  const fi = Math.max(0, l.panes.findIndex((p) => p.id === l.focused));
  let panes = l.panes;
  let targetId: string;
  if (!side) targetId = panes[fi].id;
  else if (panes.length === 1) {
    targetId = newId();
    panes = [...panes, { id: targetId, tabs: [], active: null, size: panes[0].size }];
  } else targetId = (panes[fi + 1] ?? panes[fi - 1]).id;
  panes = panes.map((p) => (p.id === targetId ? withTab(p, tab) : where && p.id === where.id && where.id !== targetId ? withoutTab(p, tab) : p));
  return prune({ panes, focused: targetId });
}

export function activateTab(l: Layout, paneId: string, tab: string): Layout {
  return { panes: l.panes.map((p) => (p.id === paneId ? { ...p, active: tab } : p)), focused: paneId };
}

export function closeTab(l: Layout, paneId: string, tab: string): Layout {
  return prune({ ...l, panes: l.panes.map((p) => (p.id === paneId ? withoutTab(p, tab) : p)) });
}

/** Closes a tab wherever it is open (a deleted guide). */
export function closeEverywhere(l: Layout, tab: string): Layout {
  return prune({ ...l, panes: l.panes.map((p) => withoutTab(p, tab)) });
}

/** Moves a tab to another pane, before `before` (or at the end); `toId` null makes a new pane at the right. */
export function moveTab(l: Layout, tab: string, fromId: string, toId: string | null, before: string | null = null): Layout {
  let panes = l.panes.map((p) => (p.id === fromId ? withoutTab(p, tab) : p));
  let target = toId;
  if (!target || !panes.some((p) => p.id === target)) {
    if (panes.length >= MAX_PANES) return l;
    target = newId();
    const fi = panes.findIndex((p) => p.id === fromId);
    panes = [...panes.slice(0, fi + 1), { id: target, tabs: [], active: null, size: panes[fi]?.size ?? 1 }, ...panes.slice(fi + 1)];
  }
  panes = panes.map((p) => {
    if (p.id !== target) return p;
    const tabs = p.tabs.filter((t) => t !== tab);
    const at = before && tabs.includes(before) ? tabs.indexOf(before) : tabs.length;
    return { ...p, tabs: [...tabs.slice(0, at), tab, ...tabs.slice(at)], active: tab };
  });
  return prune({ panes, focused: target });
}

export function resizePanes(l: Layout, sizes: number[]): Layout {
  return { ...l, panes: l.panes.map((p, i) => ({ ...p, size: Math.max(0.15, sizes[i] ?? p.size) })) };
}
