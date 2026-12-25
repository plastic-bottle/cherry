// Types for the infrastructure that isn't specific to this app: background jobs, AI runs, and model
// settings. Iris has equivalents of these.

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelChoice {
  id: string;
  label: string;
}

/** Token usage and time of one AI run. */
export interface AgentStats {
  apiCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  durationMs: number;
  /** Of that, the time the AI spent writing out the input of the app's tools (what it submits). */
  writingMs?: number;
  /** Estimated from the tokens; absent when the model's price isn't known. */
  costUsd?: number;
}

export const emptyStats = (): AgentStats => ({ apiCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, durationMs: 0, writingMs: 0 });

export type JobState = "running" | "done" | "failed" | "cancelled";

export interface JobInfo {
  id: string;
  /** What the job does, e.g. "sync" or "guide". */
  kind: string;
  /** At most one job runs per key at a time. */
  key: string;
  label: string;
  state: JobState;
  startedAt: number;
}

/** What a job reports while it runs; a client that connects late gets them all again. */
export type JobEvent =
  | { type: "status"; at: number; message: string }
  | { type: "note"; at: number; text: string }
  | { type: "progress"; at: number; done: number; total: number; label?: string }
  | { type: "stats"; at: number; stats: AgentStats }
  /** Something the job made is ready to show before it's done (a study guide's draft). */
  | { type: "partial"; at: number }
  | { type: "done"; at: number; result?: unknown }
  | { type: "failed"; at: number; message: string }
  | { type: "cancelled"; at: number };
