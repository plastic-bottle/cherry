import { useEffect, useState } from "react";
import type { Effort } from "../../../core/shared/types.ts";
import { useEscape } from "../../../core/client/hooks.tsx";
import { TOKEN_WARN_DAYS } from "../../../shared/tokenNotice.ts";
import type { AppStatus, CourseChoice, LibraryCourse, Settings, TokenStatus } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { InstructionsSection } from "./InstructionsSection.tsx";
import { WebsitesSection } from "./WebsitesSection.tsx";

const dayInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const endOfDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59).getTime();
};

/** When the token expires: as Canvas says, or as the user enters it when Canvas doesn't. */
function TokenExpiry({ info, manual, onManual }: { info: TokenStatus | null; manual: string; onManual: (v: string) => void }) {
  const date = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  if (info?.rejectedAt) {
    return <p className="error-text small token-expiry">Canvas rejected this token: it may have expired or been deleted. Paste a new one above.</p>;
  }
  if (info?.source === "canvas") {
    if (info.expiresAt === null) return <p className="muted small token-expiry">This token doesn't expire.</p>;
    const days = Math.ceil((info.expiresAt - Date.now()) / 86400_000);
    return (
      <p className={`small token-expiry ${days <= TOKEN_WARN_DAYS ? "error-text" : "muted"}`}>
        {days <= 0 ? `This token expired on ${date(info.expiresAt)}.` : `This token expires on ${date(info.expiresAt)}, in ${days} day${days === 1 ? "" : "s"}.`} Cherry
        reminds you {TOKEN_WARN_DAYS} days before.
      </p>
    );
  }
  return (
    <div className="row align-center token-expiry">
      <span className="muted small">
        Canvas didn't say when this token expires. If you gave it an expiry date, enter it to be reminded {TOKEN_WARN_DAYS} days before:
      </span>
      <input className="input small date-input" type="date" value={manual} onChange={(e) => onManual(e.target.value)} />
    </div>
  );
}

interface Props {
  status: AppStatus;
  notice?: string | null;
  onClose: () => void;
  onSaved: (changedCanvas: boolean) => void;
  /** The synced courses (for choosing a website's course). */
  courses: LibraryCourse[];
  /** A course website was added or removed (the to-do list changed). */
  onWebsitesChanged: () => void;
  /** The AI started following the course instructions (follow that job). */
  onAiStarted: () => void;
}

const EFFORTS: Array<{ id: Effort; label: string }> = [
  { id: "low", label: "Low — fastest, uses the least" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High — recommended" },
  { id: "xhigh", label: "Extra high" },
  { id: "max", label: "Max — most thorough, uses the most" },
];

export function SettingsDialog({ status, notice, onClose, onSaved, courses: libraryCourses, onWebsitesChanged, onAiStarted }: Props) {
  const s = status.settings;
  useEscape(onClose);
  const [canvasUrl, setCanvasUrl] = useState(s.canvasUrl);
  const [token, setToken] = useState("");
  const [test, setTest] = useState<{ running: boolean; ok?: boolean; message?: string }>({ running: false });
  const [tokenInfo, setTokenInfo] = useState<TokenStatus | null>(status.token);
  /** The expiry date the user entered (YYYY-MM-DD), for when Canvas doesn't say. */
  const [manualExpiry, setManualExpiry] = useState(s.tokenExpiresAt ? dayInput(s.tokenExpiresAt) : "");
  const [courses, setCourses] = useState<CourseChoice[] | null>(null);
  const [coursesError, setCoursesError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[] | null>(s.courseIds);
  const [showPast, setShowPast] = useState(false);
  const [syncDir, setSyncDir] = useState(s.syncDir);
  const [skipVideos, setSkipVideos] = useState(s.skipVideos);
  const [maxFileMb, setMaxFileMb] = useState(String(s.maxFileMb));
  const known = status.models.some((m) => m.id === s.model);
  const [modelChoice, setModelChoice] = useState(known ? s.model : "custom");
  const [customModel, setCustomModel] = useState(known ? "" : s.model);
  const [effort, setEffort] = useState<Effort>(s.effort);
  const [aiLinkFiles, setAiLinkFiles] = useState(s.aiLinkFiles);
  const [aiReadPages, setAiReadPages] = useState(s.aiReadPages);
  const [instructions, setInstructions] = useState<Record<string, string>>({ ...(s.courseInstructions ?? {}) });
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCourses = async () => {
    setCoursesError(null);
    try {
      const list = await api.courses();
      setCourses(list);
      setPicked((p) => p ?? list.filter((c) => c.selected).map((c) => c.id));
    } catch (err) {
      setCoursesError((err as Error).message);
    }
  };

  useEffect(() => {
    if (s.tokenSet && s.canvasUrl) void loadCourses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Saves the Canvas address and token, then checks them and lists the courses. */
  const connect = async () => {
    setTest({ running: true });
    try {
      const patch: Partial<Settings> = { canvasUrl };
      if (token.trim()) patch.canvasToken = token.trim();
      const saved = await api.saveSettings(patch);
      setCanvasUrl(saved.canvasUrl);
      if (token.trim()) setManualExpiry("");
      setToken("");
      const r = await api.testCanvas();
      setTest({ running: false, ok: r.ok, message: r.message });
      setTokenInfo(r.token);
      if (r.ok) await loadCourses();
      onSaved(true);
    } catch (err) {
      setTest({ running: false, ok: false, message: (err as Error).message });
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const patch: Partial<Settings> = {
        canvasUrl,
        syncDir,
        skipVideos,
        maxFileMb: Number(maxFileMb) || s.maxFileMb,
        model: modelChoice === "custom" ? customModel : modelChoice,
        effort,
        aiLinkFiles,
        aiReadPages,
        courseInstructions: Object.fromEntries(
          Object.entries(instructions)
            .map(([id, text]) => [id, text.trim()])
            .filter(([, text]) => text),
        ),
      };
      if (token.trim()) patch.canvasToken = token.trim();
      if (apiKey.trim()) patch.apiKey = apiKey.trim();
      else if (clearKey) patch.apiKey = "";
      if (courses && picked) patch.courseIds = picked;
      const expiry = manualExpiry ? endOfDay(manualExpiry) : null;
      if (tokenInfo?.source !== "canvas" && expiry !== s.tokenExpiresAt) patch.tokenExpiresAt = expiry;
      await api.saveSettings(patch);
      onSaved(canvasUrl !== s.canvasUrl || !!token.trim() || JSON.stringify(picked) !== JSON.stringify(s.courseIds));
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const shown = courses?.filter((c) => showPast || c.current || picked?.includes(c.id)) ?? [];
  const hiddenPast = (courses?.length ?? 0) - shown.length;

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Settings</h2>
        {notice && <div className="banner info">{notice}</div>}

        <section>
          <h3>Canvas</h3>
          <div className="row">
            <label className="field">
              <span>Your school's Canvas address</span>
              <input value={canvasUrl} placeholder="canvas.school.edu" onChange={(e) => setCanvasUrl(e.target.value)} />
            </label>
            <label className="field">
              <span>Access token</span>
              <input
                type="password"
                autoComplete="off"
                placeholder={s.tokenSet ? `Token saved (${s.tokenHint}) — type to replace` : "Paste your token"}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
          </div>
          <div className="row align-center spaced">
            <button className="btn small" onClick={() => void connect()} disabled={test.running || !canvasUrl.trim() || (!s.tokenSet && !token.trim())}>
              {test.running ? "Connecting…" : s.tokenSet && !token.trim() ? "Test connection" : "Connect"}
            </button>
            {test.message && <span className={test.ok ? "ok-text" : "error-text"}>{test.message}</span>}
          </div>
          {(s.tokenSet || tokenInfo) && !token.trim() && <TokenExpiry info={tokenInfo} manual={manualExpiry} onManual={setManualExpiry} />}
          <small className="muted settings-hint">
            To make a token: in Canvas, open <b>Account → Settings</b>, scroll to <b>Approved integrations</b>, and press <b>+ New access token</b>. It's stored
            only on this computer (in data/settings.json) and only sent to your Canvas. Cherry only reads from Canvas; it never submits or changes anything there.
          </small>
        </section>

        <section>
          <h3>Courses to sync</h3>
          {!s.tokenSet && !courses && <p className="muted small">Connect to Canvas to choose courses.</p>}
          {coursesError && <div className="banner error">{coursesError}</div>}
          {s.tokenSet && !courses && !coursesError && <p className="muted small">Loading your courses…</p>}
          {courses && (
            <>
              <div className="course-list">
                {shown.map((c) => (
                  <label key={c.id} className="field checkbox course-choice">
                    <input
                      type="checkbox"
                      checked={!!picked?.includes(c.id)}
                      onChange={(e) => setPicked((p) => (e.target.checked ? [...(p ?? []), c.id] : (p ?? []).filter((x) => x !== c.id)))}
                    />
                    <span>
                      {c.name}
                      <small className="muted">
                        {[c.code !== c.name ? c.code : null, c.term, c.current ? "current" : null].filter(Boolean).join(" · ")}
                      </small>
                    </span>
                  </label>
                ))}
                {shown.length === 0 && <p className="muted small">No current courses.</p>}
              </div>
              {hiddenPast > 0 && (
                <button className="btn small ghost" onClick={() => setShowPast(true)}>
                  Show {hiddenPast} past course{hiddenPast === 1 ? "" : "s"}
                </button>
              )}
            </>
          )}
        </section>

        <WebsitesSection courses={libraryCourses} aiOn={aiReadPages} onChanged={onWebsitesChanged} />

        <InstructionsSection
          courses={libraryCourses}
          saved={s.courseInstructions ?? {}}
          value={instructions}
          onChange={(id, text) => setInstructions((m) => ({ ...m, [id]: text }))}
          onStarted={onAiStarted}
        />

        <section>
          <h3>Files</h3>
          <label className="field">
            <span>Sync folder</span>
            <input value={syncDir} placeholder={s.syncDirResolved} onChange={(e) => setSyncDir(e.target.value)} />
            <small className="muted">Where the courses' files go, one folder per course. Empty: {s.syncDirResolved}</small>
          </label>
          <div className="row">
            <label className="field checkbox">
              <input type="checkbox" checked={skipVideos} onChange={(e) => setSkipVideos(e.target.checked)} />
              <span>
                Skip videos and audio
                <small className="muted">Lecture recordings are large; they stay on Canvas.</small>
              </span>
            </label>
            <label className="field">
              <span>Skip files larger than (MB)</span>
              <input type="number" min={1} value={maxFileMb} onChange={(e) => setMaxFileMb(e.target.value)} />
            </label>
          </div>
        </section>

        <section>
          <h3>AI (study guides, exam dates, finding files, reading websites)</h3>
          <label className="field">
            <span>Anthropic API key</span>
            <input
              type="password"
              autoComplete="off"
              placeholder={s.apiKeySet ? `Key saved (${s.apiKeyHint}) — type to replace` : "sk-ant-…"}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {s.apiKeyRefused && <small className="error-text">Anthropic refused this key the last time the AI ran.</small>}
            <small className="muted">
              {s.apiKeyFromEnv
                ? "Currently using the ANTHROPIC_API_KEY environment variable."
                : "Stored locally in data/settings.json and only sent to the Anthropic API."}{" "}
              Runs are billed to it per token.{" "}
              {s.apiKeySet && !s.apiKeyFromEnv && (
                <label className="inline">
                  <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} /> Remove saved key
                </label>
              )}
            </small>
          </label>
          <div className="row">
            <label className="field">
              <span>Model</span>
              <select value={modelChoice} onChange={(e) => setModelChoice(e.target.value)}>
                {status.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                <option value="custom">Other model id…</option>
              </select>
              {modelChoice === "custom" && <input placeholder="model id" value={customModel} onChange={(e) => setCustomModel(e.target.value)} />}
            </label>
            <label className="field">
              <span>Effort</span>
              <select value={effort} onChange={(e) => setEffort(e.target.value as Effort)}>
                {EFFORTS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field checkbox">
            <input type="checkbox" checked={aiLinkFiles} onChange={(e) => setAiLinkFiles(e.target.checked)} />
            <span>
              After each sync, have the AI find files for to-do items that have none
              <small className="muted">
                It reads the courses' file names and modules, not the files, at low effort, and only for open items it hasn't looked at since their course's
                files changed, so a sync with nothing new costs nothing. Off: use Find files in the to-do list when you want it.
              </small>
            </span>
          </label>
          <label className="field checkbox">
            <input type="checkbox" checked={aiReadPages} onChange={(e) => setAiReadPages(e.target.checked)} />
            <span>
              After each sync, have the AI read course websites without a calendar feed
              <small className="muted">
                Only websites whose pages changed since it last read them, at low effort. Websites with a feed never need it. Off: use Read now under Course websites.
              </small>
            </span>
          </label>
        </section>

        {error && <div className="banner error">{error}</div>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
