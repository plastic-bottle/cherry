// Fetch helpers for the app's JSON API (from Iris's client/src/api.ts).
import type { JobEvent } from "../shared/types.ts";

export async function req<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = { method, signal };
  if (body !== undefined) {
    if (typeof body === "string") {
      init.body = body;
      init.headers = { "Content-Type": "text/plain; charset=utf-8" };
    } else {
      init.body = JSON.stringify(body);
      init.headers = { "Content-Type": "application/json" };
    }
  }
  return parse<T>(await fetch(url, init));
}

export async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j?.error) message = j.error;
    } catch {
      // not JSON
    }
    throw new Error(message);
  }
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

/**
 * Follows a job's events (all of them so far, then new ones) until it ends. Returns a function that
 * stops following.
 */
export function followJob(jobId: string, onEvent: (e: JobEvent) => void): () => void {
  const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  let ended = false;
  es.onmessage = (m) => {
    const e = JSON.parse(m.data) as JobEvent;
    onEvent(e);
    if (e.type === "done" || e.type === "failed" || e.type === "cancelled") {
      ended = true;
      es.close();
    }
  };
  es.onerror = () => {
    // The server restarted (the job is gone) or the connection dropped for good.
    if (!ended && es.readyState === EventSource.CLOSED) onEvent({ type: "failed", at: Date.now(), message: "Lost the connection to the server." });
  };
  return () => es.close();
}

export const cancelJob = (jobId: string) => req<{ ok: boolean }>("POST", `/api/jobs/${encodeURIComponent(jobId)}/cancel`);
