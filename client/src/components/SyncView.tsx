// The sync's progress, and the last sync's report: per course, what was downloaded, skipped or failed.
import { useState } from "react";
import { plural } from "../../../core/shared/format.ts";
import type { SyncReport } from "../../../shared/types.ts";
import type { JobView } from "../lib/jobs.ts";
import { Chevron } from "./Icon.tsx";
import { JobProgress } from "./JobProgress.tsx";

interface Props {
  report: SyncReport | null;
  job: JobView | null;
  connected: boolean;
  syncDir: string;
  onSync: () => void;
  onCancel: (jobId: string) => void;
  onOpenFolder: () => void;
}

export function SyncView({ report, job, connected, syncDir, onSync, onCancel, onOpenFolder }: Props) {
  const running = job?.state === "running";
  return (
    <div className="sync-view">
      <div className="pane-toolbar">
        <b>Sync</b>
        <span className="muted small" title={syncDir}>
          into {syncDir}
        </span>
        <span className="spacer" />
        <button className="btn small ghost" onClick={onOpenFolder}>
          Open folder
        </button>
        <button className="btn small" onClick={onSync} disabled={!connected || running}>
          Sync now
        </button>
      </div>
      <div className="sync-body">
        {running && job && <JobProgress job={job} onCancel={() => onCancel(job.info.id)} showNotes={false} />}
        {!running && job?.state === "failed" && (
          <div className="banner error">
            <b>The sync didn't finish:</b> {job.error}
          </div>
        )}
        {!report && !running && <div className="empty-state small">No sync yet.</div>}
        {report && !running && (
          <>
            <div className="muted small sync-when">
              Last sync {new Date(report.finishedAt).toLocaleString()}, took {Math.max(1, Math.round((report.finishedAt - report.startedAt) / 1000))}s
              {report.cancelled ? " (cancelled)" : ""}.
            </div>
            {report.error && (
              <div className="banner error">
                <b>The sync failed:</b> {report.error}
              </div>
            )}
            {report.courses.map((c) => (
              <CourseReport key={c.id} c={c} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function CourseReport({ c }: { c: SyncReport["courses"][number] }) {
  const [open, setOpen] = useState(false);
  const changed = c.added.length + c.updated.length;
  return (
    <div className={`sync-course ${c.errors.length ? "has-errors" : ""}`}>
      <button className="todo-group-head" onClick={() => setOpen((v) => !v)}>
        <Chevron open={open} />
        <span>{c.name}</span>
        <span className="spacer" />
        <span className="muted small">{plural(c.files, "file")}</span>
        {changed > 0 && <span className="chip ok">{changed} new or updated</span>}
        {c.skipped.length > 0 && <span className="chip muted-chip">{c.skipped.length} skipped</span>}
        {c.errors.length > 0 && <span className="chip sev-error">{plural(c.errors.length, "problem")}</span>}
      </button>
      {open && (
        <div className="sync-detail">
          {c.errors.map((e, i) => (
            <div key={`e${i}`} className="error-text small">
              {e}
            </div>
          ))}
          {c.added.map((p) => (
            <div key={`a${p}`} className="small">
              <span className="ok-text">New</span> {p}
            </div>
          ))}
          {c.updated.map((p) => (
            <div key={`u${p}`} className="small">
              <span className="muted">Updated</span> {p}
            </div>
          ))}
          {c.skipped.map((s, i) => (
            <div key={`s${i}`} className="small muted">
              Skipped {s.name}: {s.reason}
            </div>
          ))}
          {!c.errors.length && !changed && !c.skipped.length && <div className="small muted">Nothing changed.</div>}
        </div>
      )}
    </div>
  );
}
