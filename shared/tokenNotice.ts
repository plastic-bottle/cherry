// When to warn that the Canvas access token is about to expire (or has), and what to say.
import type { TokenStatus } from "./types.ts";

/** Warn this many days before the token expires. */
export const TOKEN_WARN_DAYS = 14;
const DAY = 86400_000;

export interface TokenNotice {
  level: "warn" | "error";
  text: string;
  /** Identifies the situation, so dismissing one notice doesn't hide the next (e.g. "expired"). */
  key: string;
}

const RENEW = "Make a new one in Canvas (Account → Settings → Approved integrations) and enter it in Settings";

function whenText(expiresAt: number, now: number): string {
  const startOfToday = new Date(now).setHours(0, 0, 0, 0);
  const days = Math.floor((new Date(expiresAt).setHours(0, 0, 0, 0) - startOfToday) / DAY);
  const date = new Date(expiresAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (days <= 0) return `today (${new Date(expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })})`;
  if (days === 1) return `tomorrow (${date})`;
  return `in ${days} days (${date})`;
}

export function tokenNotice(t: TokenStatus | null, now = Date.now()): TokenNotice | null {
  if (!t) return null;
  if (t.rejectedAt) {
    return { level: "error", key: `rejected:${t.rejectedAt}`, text: `Canvas rejected your access token, so syncing has stopped: it may have expired or been deleted. ${RENEW}.` };
  }
  if (t.expiresAt === null) return null;
  if (t.expiresAt <= now) {
    const date = new Date(t.expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return { level: "error", key: `expired:${t.expiresAt}`, text: `Your Canvas access token expired on ${date}, so syncing has stopped. ${RENEW}.` };
  }
  if (t.expiresAt - now <= TOKEN_WARN_DAYS * DAY) {
    return { level: "warn", key: `expiring:${t.expiresAt}`, text: `Your Canvas access token expires ${whenText(t.expiresAt, now)}. ${RENEW} before then, or syncing will stop.` };
  }
  return null;
}
