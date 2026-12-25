// A running job's progress: its latest status, a bar when it counts, and a log of what it reported
// (Iris's formalization progress, for any job).
import { useEffect, useRef } from "react";
import { Elapsed } from "../../../core/client/hooks.tsx";
import { RichText } from "../../../core/client/RichText.tsx";
import { formatCost, formatTokens } from "../../../core/shared/format.ts";
import type { AgentStats } from "../../../core/shared/types.ts";
import { jobProgress, type JobView } from "../lib/jobs.ts";

export function JobProgress({
  job,
  onCancel,
  pause,
  showNotes = true,
}: {
  job: JobView;
  onCancel?: () => void;
  /** A job that can stop and go on later from where it got to. */
  pause?: { disabled: boolean; onClick: () => void };
  showNotes?: boolean;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const { status, progress } = jobProgress(job);
  const items = job.events.filter((e) => e.type === "status" || (showNotes && e.type === "note"));
  let stats: AgentStats | null = null;
  for (const e of job.events) if (e.type === "stats") stats = e.stats;
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [items.length]);

  return (
    <div className="progress">
      <div className="progress-head">
        <span className="spinner" />
        <span>{status ?? "Working…"}</span>
        <Elapsed since={job.info.startedAt} />
        {stats && stats.outputTokens > 0 && <span className="muted small">· {formatTokens(stats.outputTokens)} output tokens{stats.costUsd === undefined ? "" : ` · ${formatCost(stats.costUsd)}`}</span>}
        <span className="spacer" />
        {pause && (
          <button className="btn small" {...pause}>
            Pause
          </button>
        )}
        {onCancel && (
          <button className="btn small danger" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {progress && progress.total > 0 && (
        <div className="progress-bar" title={`${progress.done} of ${progress.total}`}>
          <div style={{ width: `${Math.round((100 * progress.done) / progress.total)}%` }} />
        </div>
      )}
      <div className="progress-log" ref={listRef}>
        {items.map((e, i) =>
          e.type === "note" ? (
            <div key={i} className="log-note">
              <RichText text={e.text} />
            </div>
          ) : e.type === "status" ? (
            <div key={i} className="log-status">
              {e.message}
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}
