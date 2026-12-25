// A notice across the top of the app, under the top bar: the Canvas access token is about to expire,
// has expired, or was refused. "Remind me tomorrow" hides it for a day; a new situation (the token
// expired, a new token) shows again at once.
import { useNow, useStored } from "../../../core/client/hooks.tsx";
import { tokenNotice } from "../../../shared/tokenNotice.ts";
import type { TokenStatus } from "../../../shared/types.ts";

export function NoticeBar({ token, onSettings }: { token: TokenStatus | null; onSettings: () => void }) {
  const now = useNow(60_000);
  const [snoozed, setSnoozed] = useStored<{ key: string; until: number } | null>("token-notice-snoozed", null);
  const notice = tokenNotice(token, now);
  if (!notice || (snoozed && snoozed.key === notice.key && snoozed.until > now)) return null;
  return (
    <div className={`notice-bar ${notice.level}`} role="alert">
      <span className="notice-text">{notice.text}</span>
      <span className="spacer" />
      <button className="btn small primary" onClick={onSettings}>
        Enter a new token…
      </button>
      <button className="btn small ghost" onClick={() => setSnoozed({ key: notice.key, until: now + 86400_000 })}>
        Remind me tomorrow
      </button>
    </div>
  );
}
