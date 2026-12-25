import { timeAgo } from "../../../core/shared/format.ts";
import { useNow } from "../../../core/client/hooks.tsx";
import type { PublicSettings, SyncReport } from "../../../shared/types.ts";
import { jobProgress, type JobView } from "../lib/jobs.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  connected: boolean;
  lastSync: SyncReport | null;
  sync: JobView | null;
  /** Null until loaded. */
  settings: PublicSettings | null;
  onSync: () => void;
  onShowSync: () => void;
  onStudyGuide: () => void;
  onSettings: () => void;
  onToggleSidebar: () => void;
  sidebarOpen: boolean;
}

export function TopBar(props: Props) {
  useNow(30_000);
  const syncing = props.sync?.state === "running";
  const { progress } = jobProgress(syncing ? props.sync : null);
  const last = props.lastSync;
  const syncLabel = syncing
    ? progress && progress.total > 0 && progress.label !== undefined
      ? `Syncing… ${progress.done}/${progress.total}`
      : "Syncing…"
    : last
      ? last.error
        ? "Last sync failed"
        : `Synced ${timeAgo(last.finishedAt)}`
      : props.connected
        ? "Not synced yet"
        : "Not connected to Canvas";
  const syncProblem = !syncing && last && (last.error || !last.ok);

  return (
    <header className="topbar">
      <button
        className={`btn small ghost icon ${props.sidebarOpen ? "active" : ""}`}
        title={props.sidebarOpen ? "Hide the library" : "Show the library"}
        onClick={props.onToggleSidebar}
      >
        <Icon name="folder" size={15} />
      </button>
      <div className="brand">
        <span className="logo">§</span>
        <span className="brand-name">Cherry</span>
      </div>

      <button className="btn" onClick={props.onSync} disabled={!props.connected || syncing} title="Download what's new on Canvas: files, assignments, deadlines">
        {syncing ? <span className="spinner small" /> : <Icon name="sync" />}
        Sync
      </button>
      <button
        className={`sync-state ${syncProblem ? "error" : ""}`}
        onClick={props.onShowSync}
        title={last ? `Last sync: ${new Date(last.finishedAt).toLocaleString()}. Click for the report.` : "Click for the sync report"}
      >
        {syncLabel}
        {syncProblem && !last?.error ? " · with problems" : ""}
      </button>

      <span className="spacer" />

      <button className="btn primary" onClick={props.onStudyGuide} disabled={!props.connected} title="Have the AI write a study guide from documents you choose">
        <Icon name="guide" />
        Study guide…
      </button>
      {props.settings && (!props.settings.apiKeySet || props.settings.apiKeyRefused) && (
        <button
          className="service-status bad"
          title={props.settings.apiKeySet ? "Anthropic refused your API key, so the AI can't run" : "The AI needs an Anthropic API key; the rest of the app works without one"}
          onClick={props.onSettings}
        >
          <span className="dot" />
          {props.settings.apiKeySet ? "API key refused" : "Add an API key"}
        </button>
      )}
      <button className="btn ghost icon" title="Settings" onClick={props.onSettings}>
        ⚙
      </button>
    </header>
  );
}
