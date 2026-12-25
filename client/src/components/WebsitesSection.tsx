// Settings: the course websites the to-do list reads deadlines from. Adding and removing take effect
// right away (a website is read as soon as it's added).
import { useEffect, useState } from "react";
import { plural, timeAgo } from "../../../core/shared/format.ts";
import { checkNote } from "../../../shared/aiCheck.ts";
import type { LibraryCourse, WebsiteInfo } from "../../../shared/types.ts";
import { siteName } from "../../../shared/webItems.ts";
import { api } from "../api.ts";
import { labelColors } from "../lib/courseLabels.ts";
import { CourseTag } from "./CourseTag.tsx";

function statusLine(w: WebsiteInfo, aiOn: boolean): { text: string; error?: boolean } {
  const st = w.state;
  const when = st.checkedAt ? `read ${timeAgo(st.checkedAt)}` : "not read yet";
  if (st.error && !st.kind) return { text: `Couldn't read it: ${st.error}`, error: true };
  const failed = st.error ? ` · the last read failed: ${st.error}` : "";
  if (st.kind === "feed") return { text: `Calendar feed · ${plural(w.deadlines, "deadline")} · ${when}${failed}`, error: !!st.error };
  if (st.kind === "page") {
    const pages = plural(st.pages.length, "page");
    if (w.unread) return { text: `No calendar feed; ${pages} for the AI to read${aiOn ? " (it starts after a sync, or now)" : ""}${failed}`, error: !!st.error };
    const check = checkNote(st.check);
    return { text: `Read by the AI from ${pages} · ${plural(w.deadlines, "deadline")} · ${when}${failed}${check ? ` · checking the deadlines ${check}` : ""}`, error: !!st.error || !!check };
  }
  return { text: when };
}

export function WebsitesSection({ courses, aiOn, onChanged }: { courses: LibraryCourse[]; aiOn: boolean; onChanged: () => void }) {
  const [list, setList] = useState<WebsiteInfo[] | null>(null);
  const [url, setUrl] = useState("");
  const [course, setCourse] = useState<string>("new");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .websites()
      .then(setList)
      .catch((err: Error) => setError(err.message));
  }, []);

  const colors = labelColors(courses, (list ?? []).filter((w) => w.source.courseId === null).map((w) => w.source.courseName));
  const tagOf = (w: WebsiteInfo) => {
    const c = w.source.courseId !== null ? courses.find((x) => x.id === w.source.courseId) : undefined;
    if (c) return <CourseTag code={c.code || c.name} color={c.color} title={c.name} />;
    return <CourseTag code={w.source.courseName} color={colors.get(w.source.courseName) ?? courses.length} />;
  };

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const info = await api.addWebsite({ url, courseId: course === "new" ? null : Number(course), courseName: course === "new" ? name : "" });
      setList((l) => [...(l ?? []), info]);
      setUrl("");
      setName("");
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setError(null);
    try {
      setList(await api.removeWebsite(id));
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const readNow = async () => {
    setError(null);
    try {
      await api.readWebsites();
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section>
      <h3>Course websites</h3>
      <small className="muted settings-hint">
        Deadlines on course websites outside Canvas (readings, labs, exams) join the to-do list, and each sync reads them again. A website with a calendar feed (the
        link a course gives for adding its deadlines to your calendar) is read exactly; the app finds it on the page or its Calendar or Schedule page. For a website
        without one, the AI reads its pages when they change, and each date it finds shows the words on the page it came from. Deadlines already past when you add a
        website are left off the list.
      </small>
      {list && list.length > 0 && (
        <div className="website-list">
          {list.map((w) => {
            const line = statusLine(w, aiOn);
            return (
              <div key={w.source.id} className="website-row">
                <div className="website-main">
                  <div className="website-name">
                    {tagOf(w)}
                    <a href={w.source.url} target="_blank" rel="noreferrer" title={w.source.url}>
                      {w.state.title && w.state.title !== siteName(w.source.url) ? `${w.state.title} (${siteName(w.source.url)})` : siteName(w.source.url)}
                    </a>
                  </div>
                  <div className={`small ${line.error ? "error-text" : "muted"}`}>{line.text}</div>
                </div>
                {w.unread && (
                  <button className="btn small ghost" onClick={() => void readNow()} title="Have the AI read its pages now. Costs a little.">
                    Read now
                  </button>
                )}
                <button className="btn small ghost" onClick={() => void remove(w.source.id)} title="Stop reading this website; its items leave the to-do list">
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="row align-end website-add">
        <label className="field grow">
          <span>Website</span>
          <input value={url} placeholder="py.example.edu/fall26" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && url.trim() && void add()} />
        </label>
        <label className="field">
          <span>Course</span>
          <select value={course} onChange={(e) => setCourse(e.target.value)}>
            <option value="new">A course not on Canvas…</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code || c.name}
              </option>
            ))}
          </select>
        </label>
        {course === "new" && (
          <label className="field">
            <span>Its name</span>
            <input value={name} placeholder="1.234" onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <button className="btn small" onClick={() => void add()} disabled={busy || !url.trim() || (course === "new" && !name.trim())}>
          {busy ? "Reading it…" : "Add"}
        </button>
      </div>
      {error && <div className="banner error">{error}</div>}
    </section>
  );
}
