// A small client for the Canvas REST API: authenticated GETs, pagination through Link headers,
// retries when Canvas throttles, and downloading files. Callers can ask for many things at once; the
// client keeps at most MAX_IN_FLIGHT requests going.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export class CanvasError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | Array<string | number>>;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("Cancelled"));
    });
  });

/**
 * Requests in flight at once, per client. Canvas throttles with a "leaky bucket" (700 units, each
 * request holding 50 until it finishes), so 8 at a time stays well inside it while making a sync
 * that asks about each file separately several times faster.
 */
export const MAX_IN_FLIGHT = 8;

export class CanvasClient {
  private active = 0;
  private waiting: Array<() => void> = [];

  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly signal?: AbortSignal,
  ) {}

  /** Runs `fn` once fewer than MAX_IN_FLIGHT requests are going. */
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < MAX_IN_FLIGHT) this.active++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve)); // handed a slot by release
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private url(pathOrUrl: string, params?: Params): string {
    const u = new URL(/^https?:/.test(pathOrUrl) ? pathOrUrl : `${this.baseUrl}/api/v1${pathOrUrl}`);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, String(x));
      else u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  private async fetch(url: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.slot(() => fetch(url, { headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" }, signal: this.signal }));
      } catch (err) {
        if (this.signal?.aborted) throw err;
        if (attempt < 2) {
          await sleep(1000 * (attempt + 1), this.signal);
          continue;
        }
        throw new CanvasError(`Could not reach Canvas at ${this.baseUrl}: ${(err as Error).message}`, 0);
      }
      // Canvas throttles with 403 "Rate Limit Exceeded" (or 429).
      if ((res.status === 403 || res.status === 429) && attempt < 4) {
        const body = await res.clone().text();
        if (res.status === 429 || /rate limit/i.test(body)) {
          await sleep(2000 * (attempt + 1), this.signal);
          continue;
        }
      }
      if (res.status >= 500 && attempt < 2) {
        await sleep(1500 * (attempt + 1), this.signal);
        continue;
      }
      if (!res.ok) throw await this.error(res);
      return res;
    }
  }

  private async error(res: Response): Promise<CanvasError> {
    let detail = "";
    try {
      const j = (await res.json()) as { errors?: Array<{ message?: string }> | { message?: string }; message?: string };
      const errs = Array.isArray(j.errors) ? j.errors : j.errors ? [j.errors] : [];
      detail = errs.map((e) => e.message).filter(Boolean).join("; ") || j.message || "";
    } catch {
      // not JSON
    }
    if (res.status === 401) {
      return new CanvasError(
        detail && !/invalid access token/i.test(detail)
          ? `Canvas says you aren't allowed to see this (${detail}).`
          : "Canvas rejected the access token. Make a new one in Canvas (Account → Settings → Approved integrations → New access token) and enter it in Settings.",
        401,
      );
    }
    return new CanvasError(`Canvas answered ${res.status}${detail ? `: ${detail}` : ` ${res.statusText}`}`, res.status);
  }

  async get<T>(pathOrUrl: string, params?: Params): Promise<T> {
    return (await (await this.fetch(this.url(pathOrUrl, params))).json()) as T;
  }

  /** All pages of a list endpoint. */
  async list<T>(pathOrUrl: string, params?: Params): Promise<T[]> {
    let url: string | null = this.url(pathOrUrl, { per_page: 100, ...params });
    const out: T[] = [];
    for (let page = 0; url && page < 200; page++) {
      const res = await this.fetch(url);
      const data = (await res.json()) as T[] | { [k: string]: unknown };
      if (Array.isArray(data)) out.push(...data);
      url = nextLink(res.headers.get("link"));
    }
    return out;
  }

  /** Like `list`, but a tab the student can't see (401, 403, 404) gives null instead of an error. */
  async listOptional<T>(pathOrUrl: string, params?: Params): Promise<T[] | null> {
    try {
      return await this.list<T>(pathOrUrl, params);
    } catch (err) {
      if (err instanceof CanvasError && [401, 403, 404].includes(err.status)) return null;
      throw err;
    }
  }

  async getOptional<T>(pathOrUrl: string, params?: Params): Promise<T | null> {
    try {
      return await this.get<T>(pathOrUrl, params);
    } catch (err) {
      if (err instanceof CanvasError && [401, 403, 404].includes(err.status)) return null;
      throw err;
    }
  }

  /** Downloads a file's `url` (a link Canvas signs for the user) to `dest`, through a temporary file. */
  async download(url: string, dest: string): Promise<void> {
    const res = await this.fetch(url);
    if (!res.body) throw new Error("Empty download");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.part`;
    try {
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), fs.createWriteStream(tmp));
      fs.renameSync(tmp, dest);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      throw err;
    }
  }
}

/** The rel="next" URL of a Link header. */
export function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m) return m[1];
  }
  return null;
}
