// Settings: instructions for the AI, by course ("also make a task for each reading with a date in its
// title"). They're saved with the rest of Settings; the AI follows them after a sync when the course or
// the instructions changed (server/ai/instructions.ts).
import { useEffect, useState } from "react";
import { plural, timeAgo } from "../../../core/shared/format.ts";
import type { InstructedInfo, LibraryCourse } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { CourseTag } from "./CourseTag.tsx";

function statusLine(info: InstructedInfo | undefined, saved: string, local: string): { text: string; error?: boolean; unable?: string[]; check?: string | null } | null {
  if (!local.trim() && !saved) return null;
  if (local.trim() !== saved) return { text: saved ? "Changed: saving has the AI follow the new instructions." : "Saving has the AI follow these instructions." };
  if (!info) return null;
  if (info.error) return { text: `Couldn't follow them: ${info.error}`, error: true };
  if (info.pending) return { text: info.ranAt ? "The course changed since the AI last followed them; it will after the next sync." : "Not followed yet." };
  const did = [info.added && `${plural(info.added, "item")} added`, info.hidden && `${info.hidden} taken off the list`, info.shown && `${info.shown} put back`].filter(Boolean);
  return {
    text: `Followed ${info.ranAt ? timeAgo(info.ranAt) : ""}: ${did.length ? did.join(" · ") : info.unable.length ? "nothing changed" : "nothing to change"}`,
    unable: info.unable,
    check: info.checkNote,
  };
}

export function InstructionsSection({
  courses,
  saved,
  value,
  onChange,
  onStarted,
}: {
  courses: LibraryCourse[];
  /** The instructions as saved, by course id. */
  saved: Record<string, string>;
  /** As edited here (saved with the rest of Settings). */
  value: Record<string, string>;
  onChange: (courseId: number, text: string) => void;
  /** The AI started following them (follow that job). */
  onStarted: () => void;
}) {
  const [infos, setInfos] = useState<InstructedInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    api
      .instructions()
      .then(setInfos)
      .catch((err: Error) => setError(err.message));
  }, []);

  const followNow = async () => {
    setError(null);
    try {
      await api.runInstructions();
      setStarted(true);
      onStarted();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const unchanged = courses.every((c) => (value[c.id] ?? "").trim() === (saved[c.id] ?? ""));
  return (
    <section>
      <h3>Instructions for the AI, by course</h3>
      <small className="muted settings-hint">
        The to-do list follows the same rules for every course. To change them for one course, tell the AI how here: it can add items (“Also make a task for each
        reading with a date in its title, due that day”), take items off the list, or put back ones the rules hid. It follows them after each sync when the course or
        the instructions changed, working from what's on Canvas (titles, dates, pages and announcements; not the files' contents), and each date it adds shows the
        words it comes from. A course left empty keeps the rules as they are.
      </small>
      {courses.length === 0 && <p className="muted small">Sync your courses first.</p>}
      <div className="instructions-list">
        {courses.map((c) => {
          const line = statusLine(
            infos?.find((i) => i.courseId === c.id),
            saved[c.id] ?? "",
            value[c.id] ?? "",
          );
          return (
            <label key={c.id} className="field instructions-course">
              <span className="instructions-name">
                <CourseTag code={c.code || c.name} color={c.color} title={c.name} />
                {c.name}
              </span>
              <textarea
                className="textarea"
                rows={2}
                value={value[c.id] ?? ""}
                placeholder="None: the usual rules"
                onChange={(e) => onChange(c.id, e.target.value)}
              />
              {line && <small className={line.error ? "error-text" : "muted"}>{line.text}</small>}
              {!!line?.unable?.length && <small className="error-text">Couldn't do: {line.unable.join("; ")}</small>}
              {line?.check && <small className="error-text">Checking these changes {line.check}.</small>}
            </label>
          );
        })}
      </div>
      {Object.keys(saved).length > 0 && unchanged && (
        <div className="row align-center spaced">
          <button className="btn small ghost" onClick={() => void followNow()} disabled={started} title="Have the AI follow every course's instructions again now. Costs a little.">
            {started ? "Following them…" : "Follow them now"}
          </button>
        </div>
      )}
      {error && <div className="banner error">{error}</div>}
    </section>
  );
}
