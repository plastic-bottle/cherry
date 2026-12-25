// When the Canvas access token expires. Canvas lists the tokens a user made
// (GET /users/self/user_generated_tokens), each with its expiry and a `token_hint`: the first five
// characters of the token (after the "<shard>~" prefix that Canvas shows in front of it). The app's
// token is the one whose hint it starts with. Canvas refusing the token (401) is noted too.
import crypto from "node:crypto";
import path from "node:path";
import { readJson, writeJson } from "../../core/server/jsonStore.ts";
import type { Settings, TokenStatus } from "../../shared/types.ts";
import { STATE_DIR } from "../paths.ts";
import { CanvasError, type CanvasClient } from "./client.ts";

export interface CanvasToken {
  id: number;
  token_hint?: string | null;
  expires_at: string | null;
  workflow_state?: string;
}

interface TokenState {
  /** Which token this is about (a hash, not the token). */
  tokenHash: string;
  checkedAt: number | null;
  /** Whether Canvas said anything about the token's expiry. */
  found: boolean;
  expiresAt: number | null;
  rejectedAt: number | null;
}

const FILE = path.join(STATE_DIR, "token.json");
const RECHECK_MS = 12 * 3600_000;
const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);

/** The parts of a token a hint can be the start of: the whole token, and the part after "<shard>~". */
const tokenParts = (token: string) => [...new Set([token, token.slice(token.indexOf("~") + 1)])];

/** The token in Canvas's list that is `token`, if any. */
export function matchToken(list: CanvasToken[], token: string): CanvasToken | null {
  const parts = tokenParts(token);
  const hits = list.filter((t) => t.token_hint && t.workflow_state !== "deleted" && parts.some((p) => p.startsWith(t.token_hint!)));
  return hits.length === 1 ? hits[0] : null;
}

function readState(token: string): TokenState {
  const s = readJson<TokenState | null>(FILE, null);
  return s && s.tokenHash === hash(token) ? s : { tokenHash: hash(token), checkedAt: null, found: false, expiresAt: null, rejectedAt: null };
}

/** Asks Canvas when the token expires. Unknown (found: false) when Canvas doesn't say. */
export async function checkToken(client: CanvasClient, token: string): Promise<void> {
  const state = readState(token);
  try {
    // First make sure Canvas accepts the token at all (the lookups below treat a 401 as "not listed").
    await client.get("/users/self");
    let match: CanvasToken | null = null;
    const list = await client.listOptional<CanvasToken>("/users/self/user_generated_tokens");
    if (list) match = matchToken(list, token);
    // Older Canvas versions don't list tokens, but show one by its hint.
    for (const part of tokenParts(token)) {
      if (match) break;
      const t = await client.getOptional<CanvasToken>(`/users/self/tokens/${encodeURIComponent(part.slice(0, 5))}`);
      if (t && t.workflow_state !== "deleted") match = t;
    }
    writeJson(FILE, {
      ...state,
      checkedAt: Date.now(),
      found: !!match,
      expiresAt: match?.expires_at ? Date.parse(match.expires_at) || null : null,
      rejectedAt: null,
    } satisfies TokenState);
  } catch (err) {
    if (err instanceof CanvasError && err.status === 401) markTokenRejected(token);
    // Otherwise (offline…) keep what was known.
  }
}

/** Checks the token if it hasn't been checked in a while, waiting at most `waitMs`. */
export async function checkTokenIfStale(client: CanvasClient, token: string, waitMs = 4000): Promise<void> {
  const s = readState(token);
  if (s.checkedAt && Date.now() - s.checkedAt < RECHECK_MS) return;
  await Promise.race([checkToken(client, token), new Promise((r) => setTimeout(r, waitMs).unref())]);
}

export function markTokenRejected(token: string) {
  writeJson(FILE, { ...readState(token), rejectedAt: Date.now() } satisfies TokenState);
}

export function markTokenAccepted(token: string) {
  const s = readState(token);
  if (s.rejectedAt) writeJson(FILE, { ...s, rejectedAt: null } satisfies TokenState);
}

export function tokenStatus(s: Settings): TokenStatus | null {
  if (!s.canvasToken) return null;
  const state = readState(s.canvasToken);
  // Canvas's date wins; the user's is for when Canvas says nothing.
  // (source "canvas" with no date: Canvas says it never expires.)
  if (state.found) return { expiresAt: state.expiresAt, source: "canvas", rejectedAt: state.rejectedAt, checkedAt: state.checkedAt };
  return { expiresAt: s.tokenExpiresAt, source: s.tokenExpiresAt ? "user" : null, rejectedAt: state.rejectedAt, checkedAt: state.checkedAt };
}
