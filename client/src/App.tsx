import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cancelJob } from "../../core/client/api.ts";
import { useStored } from "../../core/client/hooks.tsx";
import { COURSE_HUES, displayName } from "../../shared/docs.ts";
import type { AppStatus, Doc, Guide, Library, TodoData, TodoItem } from "../../shared/types.ts";
import { api } from "./api.ts";
import { AddItemDialog } from "./components/AddItemDialog.tsx";
import { DocView } from "./components/DocView.tsx";
import { GuideDialog } from "./components/GuideDialog.tsx";
import { GuideView, type GuideAction } from "./components/GuideView.tsx";
import { NoticeBar } from "./components/NoticeBar.tsx";
import type { IconName } from "./components/Icon.tsx";
import { Panes, type TabInfo } from "./components/Panes.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { SyncView } from "./components/SyncView.tsx";
import { TodoView } from "./components/TodoView.tsx";
import { TopBar } from "./components/TopBar.tsx";
import { assignedDates } from "./lib/guidePeriod.ts";
import { useJobs, type JobView } from "./lib/jobs.ts";
import { openCount } from "./lib/todoGroups.ts";
import { activateTab, closeEverywhere, closeTab, initialLayout, moveTab, openTab, resizePanes, type Layout } from "./lib/layout.ts";

export function App() {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [todo, setTodo] = useState<TodoData | null>(null);
  const [settingsOpen, setSettingsOpen] = useState<{ notice?: string } | null>(null);
  const [guideDialog, setGuideDialog] = useState<{ again?: { docIds: string[]; instructions: string; title: string } } | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  /** The to-do item being changed. */
  const [editing, setEditing] = useState<TodoItem | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [layout, setLayout] = useStored<Layout>("layout", initialLayout());
  const [sidebarOpen, setSidebarOpen] = useStored("sidebar", true);
  const [sidebarWidth, setSidebarWidth] = useStored("sidebar-width", 290);
  /** Bumped when a guide's job ends, so its view reloads it. */
  const [guideVersions, setGuideVersions] = useState<Record<string, number>>({});
  const [toast, setToast] = useState<string | null>(null);

  const refreshStatus = useCallback(() => api.status().then(setStatus), []);
  const refreshLibrary = useCallback(() => api.library().then(setLibrary), []);
  const refreshTodo = useCallback(() => api.todo().then(setTodo), []);

  const refreshStatusRef = useRef(refreshStatus);
  const onJobEnd = useCallback(
    (j: JobView) => {
      // An AI run that failed may have found the API key refused: show that.
      if (j.state === "failed") void refreshStatusRef.current().catch(() => {});
      if (j.info.kind === "sync") {
        void refreshLibrary();
        void refreshTodo();
        void refreshStatusRef.current();
      } else if (j.info.kind === "exams" || j.info.kind === "links" || j.info.kind === "webpages" || j.info.kind === "instructions") void refreshTodo();
      else if (j.info.kind === "guide") {
        const id = j.info.key.replace(/^guide:/, "");
        setGuideVersions((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }));
        void refreshLibrary();
      }
    },
    [refreshLibrary, refreshTodo, refreshStatus],
  );
  const { track, byKey } = useJobs(onJobEnd);
  // Follow any job the server started on its own (the AI looking for files after a sync).
  const refreshStatusAndJobs = useCallback(
    () =>
      api.status().then((s) => {
        setStatus(s);
        s.jobs.forEach(track);
      }),
    [track],
  );
  refreshStatusRef.current = refreshStatusAndJobs;

  // First load: status, library and to-do list; follow jobs already running (after a reload).
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    api
      .status()
      .then((s) => {
        setStatus(s);
        s.jobs.forEach(track);
        if (!s.settings.tokenSet || !s.settings.canvasUrl) setSettingsOpen({ notice: "Welcome! Connect Cherry to your Canvas account to get started." });
      })
      .catch((err: Error) => setLoadError(err.message));
    void refreshLibrary().catch(() => {});
    void refreshTodo().catch(() => {});
  }, [track, refreshLibrary, refreshTodo]);

  // Refresh the status now and then, so a tab left open still learns that the token is about to expire.
  useEffect(() => {
    const t = window.setInterval(() => void refreshStatus().catch(() => {}), 30 * 60_000);
    return () => window.clearInterval(t);
  }, [refreshStatus]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const docs = useMemo(() => new Map((library?.courses ?? []).flatMap((c) => c.docs.map((d) => [d.id, d] as const))), [library]);
  const assigned = useMemo(() => assignedDates(todo?.items ?? []), [todo]);
  const courseOf = (d: Doc) => library?.courses.find((c) => c.id === d.courseId);
  const connected = !!status?.settings.tokenSet && !!status?.settings.canvasUrl;

  const open = useCallback((tab: string, side = false) => setLayout((l) => openTab(l, tab, side)), [setLayout]);

  const sync = async () => {
    try {
      const job = await api.sync();
      track(job);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const findExams = async (courseIds?: number[]) => {
    try {
      track(await api.findExams(courseIds));
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const findLinks = async () => {
    try {
      track(await api.findLinks());
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  /** Deletes an item the user added, once they say so; whether it was deleted. */
  const deleteItem = async (i: TodoItem) => {
    if (!window.confirm(`Delete “${i.title}”? This can't be undone.`)) return false;
    try {
      setTodo(await api.deleteTodo(i.id.slice(1)));
      return true;
    } catch (err) {
      setToast((err as Error).message);
      return false;
    }
  };
  const onCancel = (jobId: string) => void cancelJob(jobId);
  // A paused guide: its view reads it again, and the library shows its state.
  const guideChanged = (id: string) => {
    setGuideVersions((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }));
    void refreshLibrary();
  };
  const guideAction = async (id: string, act: GuideAction) => {
    try {
      if (act === "pause") await api.pauseGuide(id);
      else if (act === "finish") await api.finishGuide(id);
      else if (act === "archive" || act === "unarchive") await api.archiveGuide(id, act === "archive");
      else {
        const g = act === "recheck" ? await api.recheckGuide(id) : await api.resumeGuide(id);
        if (g.jobId) track({ id: g.jobId, kind: "guide", key: `guide:${g.id}`, label: g.title, state: "running", startedAt: Date.now() });
      }
      // Pausing ends the job, which reloads the guide.
      if (act !== "pause") guideChanged(id);
    } catch (err) {
      setToast((err as Error).message);
    }
  };

  const tabInfo = (tab: string): TabInfo => {
    if (tab === "todo") return { title: "To-do", icon: "check" };
    if (tab === "sync") return { title: "Sync", icon: "sync", busy: byKey("sync")?.state === "running" };
    if (tab.startsWith("doc:")) {
      const d = docs.get(tab.slice(4));
      const c = d && courseOf(d);
      return { title: d ? displayName(d) : "Missing document", icon: "file" as IconName, hue: c ? COURSE_HUES[c.color % COURSE_HUES.length] : undefined };
    }
    if (tab.startsWith("guide:")) {
      const id = tab.slice(6);
      const g = library?.guides.find((x) => x.id === id);
      return { title: g?.title ?? "Study guide", icon: "guide", busy: byKey(`guide:${id}`)?.state === "running" || g?.state === "running" };
    }
    return { title: tab, icon: "file" };
  };

  const render = (tab: string) => {
    if (tab === "todo")
      return (
        <TodoView
          todo={todo}
          courses={library?.courses ?? []}
          docOf={(id) => docs.get(id)}
          docsOf={(courseId) => library?.courses.find((c) => c.id === courseId)?.docs ?? []}
          examJob={byKey("exams")}
          linksJob={byKey("links")}
          webJob={byKey("webpages")}
          instructionsJob={byKey("instructions")}
          onFindLinks={() => void findLinks()}
          connected={connected}
          synced={!!library?.courses.length}
          onSet={(id, patch) => void api.setTodo(id, patch).then(setTodo)}
          onDelete={(i) => void deleteItem(i)}
          onProposal={(id, s) => void api.setProposal(id, s).then(setTodo)}
          onFindExams={() => void findExams()}
          onCancelJob={onCancel}
          onAdd={() => setAddOpen(true)}
          onEdit={setEditing}
          onOpenDoc={(id, side) => open(`doc:${id}`, side)}
          onConnect={() => setSettingsOpen({})}
          onSync={() => void sync()}
        />
      );
    if (tab === "sync")
      return (
        <SyncView
          report={status?.lastSync ?? null}
          job={byKey("sync")}
          connected={connected}
          syncDir={status?.settings.syncDirResolved ?? ""}
          onSync={() => void sync()}
          onCancel={onCancel}
          onOpenFolder={() => void api.openSyncFolder()}
        />
      );
    if (tab.startsWith("doc:")) {
      const d = docs.get(tab.slice(4)) ?? null;
      return <DocView doc={d} course={d ? courseOf(d) : undefined} syncDir={library?.syncDir ?? ""} onOpenDoc={(id, side) => open(`doc:${id}`, side)} />;
    }
    if (tab.startsWith("guide:")) {
      const id = tab.slice(6);
      return (
        <GuideView
          id={id}
          version={guideVersions[id] ?? 0}
          job={byKey(`guide:${id}`)}
          onCancel={onCancel}
          onAction={(act) => void guideAction(id, act)}
          onDeleted={() => {
            setLayout((l) => closeEverywhere(l, tab));
            void refreshLibrary();
          }}
          onOpenDoc={(docId, side) => open(`doc:${docId}`, side)}
          onAgain={(g: Guide) => setGuideDialog({ again: { docIds: g.docs.map((d) => d.id), instructions: g.instructions, title: g.title } })}
          docExists={(docId) => docs.has(docId)}
        />
      );
    }
    return null;
  };

  const dragSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const w0 = sidebarWidth;
    document.body.classList.add("dragging");
    const move = (ev: MouseEvent) => setSidebarWidth(Math.max(200, Math.min(520, w0 + ev.clientX - startX)));
    const up = () => {
      document.body.classList.remove("dragging");
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  if (loadError) {
    return (
      <div className="fatal">
        <h2>Could not reach the server</h2>
        <p>{loadError}</p>
        <p className="muted">
          Start it with <code>npm start</code> and reload this page.
        </p>
      </div>
    );
  }

  const focusedPane = layout.panes.find((p) => p.id === layout.focused);
  const openTodo = openCount(todo?.items ?? [], Date.now());

  return (
    <div className="app">
      <TopBar
        connected={connected}
        lastSync={status?.lastSync ?? null}
        sync={byKey("sync")}
        settings={status?.settings ?? null}
        onSync={() => void sync()}
        onShowSync={() => open("sync")}
        onStudyGuide={() => setGuideDialog({})}
        onSettings={() => setSettingsOpen({})}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
      />
      <NoticeBar token={status?.token ?? null} onSettings={() => setSettingsOpen({})} />
      <div className="workspace">
        {sidebarOpen && (
          <>
            <div className="sidebar-wrap" style={{ width: sidebarWidth }}>
              <Sidebar
                library={library}
                activeTab={focusedPane?.active ?? null}
                selecting={selecting}
                selection={selection}
                onSelecting={(on) => {
                  setSelecting(on);
                  if (!on) setSelection(new Set());
                }}
                onSelect={(ids, on) =>
                  setSelection((s) => {
                    const next = new Set(s);
                    for (const id of ids) {
                      if (on) next.add(id);
                      else next.delete(id);
                    }
                    return next;
                  })
                }
                onOpen={open}
                onStudyGuide={() => setGuideDialog({})}
                onOpenFolder={() => void api.openSyncFolder()}
                todoCount={openTodo}
              />
            </div>
            <div className="splitter" onMouseDown={dragSidebar} />
          </>
        )}
        <Panes
          layout={layout}
          tabInfo={tabInfo}
          render={render}
          onActivate={(paneId, tab) => setLayout((l) => activateTab(l, paneId, tab))}
          onClose={(paneId, tab) => setLayout((l) => closeTab(l, paneId, tab))}
          onMove={(tab, from, to, before) => setLayout((l) => moveTab(l, tab, from, to, before))}
          onResize={(sizes) => setLayout((l) => resizePanes(l, sizes))}
          onFocus={(paneId) => setLayout((l) => ({ ...l, focused: paneId }))}
        />
      </div>
      {toast && <div className="toast">{toast}</div>}

      {settingsOpen && status && (
        <SettingsDialog
          status={status}
          notice={settingsOpen.notice}
          onClose={() => setSettingsOpen(null)}
          courses={library?.courses ?? []}
          onWebsitesChanged={() => {
            // Adding a website may have started the AI reading its pages: follow that job too.
            void refreshTodo();
            void refreshStatusAndJobs();
          }}
          onAiStarted={() => {
            void refreshTodo();
            void refreshStatusAndJobs();
          }}
          onSaved={(changedCanvas) => {
            // Changed instructions start the AI following them: follow that job too.
            void refreshStatusAndJobs();
            if (changedCanvas) {
              void refreshLibrary();
              void refreshTodo();
            }
          }}
        />
      )}
      {guideDialog && library && status && (
        <GuideDialog
          library={library}
          settings={status.settings}
          selection={guideDialog.again ? [] : [...selection]}
          again={guideDialog.again}
          assigned={assigned}
          onClose={() => setGuideDialog(null)}
          onStarted={(g) => {
            setGuideDialog(null);
            setSelecting(false);
            setSelection(new Set());
            if (g.jobId) track({ id: g.jobId, kind: "guide", key: `guide:${g.id}`, label: g.title, state: "running", startedAt: Date.now() });
            void refreshLibrary();
            void refreshStatus();
            open(`guide:${g.id}`, layout.panes.length > 1 || (focusedPane?.active ?? "").startsWith("doc:"));
          }}
        />
      )}
      {editing && (
        <AddItemDialog
          courses={library?.courses ?? []}
          item={editing}
          onClose={() => setEditing(null)}
          onEdit={async (edit) => {
            setTodo(await api.setTodo(editing.id, { edit }));
          }}
          onDelete={editing.source === "custom" ? () => deleteItem(editing) : undefined}
        />
      )}
      {addOpen && (
        <AddItemDialog
          courses={library?.courses ?? []}
          onClose={() => setAddOpen(false)}
          onAdd={async (item) => {
            setTodo(await api.addTodo(item));
          }}
        />
      )}
    </div>
  );
}
