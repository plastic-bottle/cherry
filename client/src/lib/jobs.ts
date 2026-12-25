import { useCallback, useEffect, useRef, useState } from "react";
import { followJob } from "../../../core/client/api.ts";
import type { JobEvent, JobInfo, JobState } from "../../../core/shared/types.ts";

export interface JobView {
  info: JobInfo;
  events: JobEvent[];
  state: JobState;
  error?: string;
  result?: unknown;
}

/** Follows background jobs (syncs, AI runs) and calls `onEnd` when one finishes. */
export function useJobs(onEnd: (job: JobView) => void) {
  const [jobs, setJobs] = useState<Record<string, JobView>>({});
  const follows = useRef(new Map<string, () => void>());
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  const track = useCallback((info: JobInfo) => {
    if (follows.current.has(info.id)) return;
    let view: JobView = { info, events: [], state: "running" };
    setJobs((j) => ({ ...j, [info.id]: view }));
    const stop = followJob(info.id, (e) => {
      view = { ...view, events: [...view.events, e] };
      if (e.type === "done") view = { ...view, state: "done", result: e.result };
      else if (e.type === "failed") view = { ...view, state: "failed", error: e.message };
      else if (e.type === "cancelled") view = { ...view, state: "cancelled" };
      const ended = view.state !== "running";
      const snapshot = view;
      setJobs((j) => ({ ...j, [info.id]: snapshot }));
      if (ended) {
        follows.current.delete(info.id);
        onEndRef.current(snapshot);
      }
    });
    follows.current.set(info.id, stop);
  }, []);

  useEffect(() => () => follows.current.forEach((stop) => stop()), []);

  /** The latest job with this key (running or finished). */
  const byKey = useCallback(
    (key: string) =>
      Object.values(jobs)
        .filter((j) => j.info.key === key)
        .sort((a, b) => b.info.startedAt - a.info.startedAt)[0] ?? null,
    [jobs],
  );
  return { jobs, track, byKey };
}

/** The last status message and progress of a job. */
export function jobProgress(j: JobView | null) {
  let status: string | null = null;
  let progress: { done: number; total: number; label?: string } | null = null;
  for (const e of j?.events ?? []) {
    if (e.type === "status") status = e.message;
    else if (e.type === "progress") progress = e;
  }
  return { status, progress };
}
