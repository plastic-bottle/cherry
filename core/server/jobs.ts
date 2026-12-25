// Background jobs (a sync, an AI run) with events that stream to the browser over Server-Sent Events,
// generalized from Iris's server/jobs.ts: at most one job per key runs at a time, and a client
// that connects late (or reconnects after a reload) gets every event so far.
import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { JobEvent, JobInfo, JobState } from "../shared/types.ts";

type Listener = (e: JobEvent) => void;

export class Job {
  readonly id = crypto.randomBytes(6).toString("hex");
  readonly startedAt = Date.now();
  state: JobState = "running";
  readonly events: JobEvent[] = [];
  readonly listeners = new Set<Listener>();
  readonly abort = new AbortController();

  constructor(
    readonly kind: string,
    readonly key: string,
    readonly label: string,
  ) {}

  get signal() {
    return this.abort.signal;
  }

  emit(e: JobEvent) {
    this.events.push(e);
    for (const l of this.listeners) l(e);
  }

  status(message: string) {
    this.emit({ type: "status", at: Date.now(), message });
  }

  note(text: string) {
    this.emit({ type: "note", at: Date.now(), text });
  }

  progress(done: number, total: number, label?: string) {
    this.emit({ type: "progress", at: Date.now(), done, total, label });
  }

  info(): JobInfo {
    return { id: this.id, kind: this.kind, key: this.key, label: this.label, state: this.state, startedAt: this.startedAt };
  }
}

const jobs = new Map<string, Job>();
const activeByKey = new Map<string, Job>();

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function activeJob(key: string): JobInfo | null {
  return activeByKey.get(key)?.info() ?? null;
}

export function activeJobs(): JobInfo[] {
  return [...activeByKey.values()].map((j) => j.info());
}

export function cancelJob(id: string): boolean {
  const job = jobs.get(id);
  if (!job || job.state !== "running") return false;
  job.abort.abort();
  job.status("Cancelling…");
  return true;
}

/**
 * Starts `run` as a job, unless a job with the same key is running (then that one is returned).
 * What `run` resolves to becomes the "done" event's result. A rejection after the job was
 * cancelled counts as a cancellation.
 */
export function startJob(kind: string, key: string, label: string, run: (job: Job) => Promise<unknown>): JobInfo {
  const existing = activeByKey.get(key);
  if (existing) return existing.info();
  const job = new Job(kind, key, label);
  jobs.set(job.id, job);
  activeByKey.set(key, job);

  const finish = (state: JobState, event: JobEvent) => {
    job.state = state;
    job.emit(event);
    activeByKey.delete(key);
    // Keep finished jobs around briefly so a reconnecting client can read the outcome.
    setTimeout(() => jobs.delete(job.id), 10 * 60_000).unref();
  };

  // Run on the next tick so the caller gets the job's info before its first events.
  setImmediate(() => {
    run(job)
      .then((result) => finish("done", { type: "done", at: Date.now(), result }))
      .catch((err) => {
        if (job.signal.aborted) finish("cancelled", { type: "cancelled", at: Date.now() });
        else finish("failed", { type: "failed", at: Date.now(), message: err instanceof Error ? err.message : String(err) });
      });
  });
  return job.info();
}

/** Replays a job's events so far, then streams new ones until the job ends. Returns an unsubscribe function. */
export function subscribe(job: Job, listener: Listener): () => void {
  for (const e of job.events) listener(e);
  if (job.state !== "running") return () => {};
  job.listeners.add(listener);
  return () => job.listeners.delete(listener);
}

/** GET handler body for a job's events, as Server-Sent Events. */
export function streamJobEvents(req: Request, res: Response, jobId: string) {
  const job = getJob(jobId);
  if (!job) {
    res.status(404).json({ error: "No such job" });
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  const unsubscribe = subscribe(job, (e) => {
    res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (e.type === "done" || e.type === "failed" || e.type === "cancelled") res.end();
  });
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  req.on("close", () => {
    clearInterval(ping);
    unsubscribe();
  });
}
