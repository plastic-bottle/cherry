// Syncing Canvas to the computer. For each chosen course it reads assignments, modules, the Files
// tab, pages, the syllabus, calendar events and announcements, finds every file any of them link to,
// and downloads each file once, to one place in the course's folder:
//
//   <Course>/Files/<folder>/…           files listed in the Files tab, in its folders
//   <Course>/Modules/<NN Module>/…       files only reachable through a module
//   <Course>/Assignments/<Assignment>/…  files linked from an assignment's description
//   <Course>/Pages/<Page>.html           course pages, with links to synced files made local
//
// A file that hasn't changed on Canvas since the last sync isn't downloaded again.
import fs from "node:fs";
import path from "node:path";
import type { Job } from "../../core/server/jobs.ts";
import type {
  CanvasAnnouncement,
  CanvasAssignment,
  CanvasAssignmentGroup,
  CanvasCourse,
  CanvasEvent,
  CanvasFile,
  CanvasFolder,
  CanvasModule,
  CanvasModuleItem,
  CanvasPage,
  CourseSnapshot,
  SnapshotFile,
} from "../../shared/canvas.ts";
import { docTypeOf } from "../../shared/docs.ts";
import { linkedFileIds, linkedPageUrls } from "../../shared/html.ts";
import type { CourseChoice, Settings, SyncCourseReport, SyncReport } from "../../shared/types.ts";
import { readSnapshot, writeLastSync, writeSnapshot } from "../store.ts";
import { CanvasClient } from "./client.ts";
import { numbered, safeName, safePath } from "./names.ts";

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || null : null);

export function canvasClient(s: Settings, signal?: AbortSignal): CanvasClient {
  if (!s.canvasUrl || !s.canvasToken) throw new Error("Connect to Canvas first: enter your school's Canvas address and an access token in Settings.");
  return new CanvasClient(s.canvasUrl, s.canvasToken, signal);
}

// ---------------------------------------------------------------------------- courses

/** Whether a course is in the current term: not concluded, and its term (if dated) covers today. */
export function isCurrent(c: CanvasCourse, now = Date.now()): boolean {
  if (c.concluded || c.workflow_state === "completed") return false;
  const start = ms(c.term?.start_at) ?? ms(c.start_at);
  const end = ms(c.term?.end_at) ?? ms(c.end_at);
  if (end !== null && end < now) return false;
  if (start !== null && start > now + 30 * 86400_000) return false;
  return true;
}

/** The user's courses, for choosing which to sync. */
export async function listCourses(client: CanvasClient, selected: number[] | null): Promise<CourseChoice[]> {
  const courses = (await client.list<CanvasCourse>("/courses", { "include[]": ["term", "concluded"] })).filter((c) => c.name);
  const choices = courses.map((c) => ({
    id: c.id,
    name: c.name,
    code: c.course_code,
    term: c.term?.name && c.term.name !== "Default Term" ? c.term.name : null,
    current: isCurrent(c),
    selected: false,
  }));
  for (const c of choices) c.selected = selected ? selected.includes(c.id) : c.current;
  // Current courses first, then by term (newest first), then by name.
  const termEnd = (id: number) => ms(courses.find((c) => c.id === id)?.term?.end_at) ?? 0;
  return choices.sort((a, b) => Number(b.current) - Number(a.current) || termEnd(b.id) - termEnd(a.id) || a.name.localeCompare(b.name));
}

/** The courses to sync: those chosen in Settings, or the current term's when none were chosen. */
export async function coursesToSync(client: CanvasClient, s: Settings): Promise<CanvasCourse[]> {
  const all = (await client.list<CanvasCourse>("/courses", { "include[]": ["term", "concluded"] })).filter((c) => c.name);
  return s.courseIds ? all.filter((c) => s.courseIds!.includes(c.id)) : all.filter((c) => isCurrent(c));
}

/** The folder a course's files go in: its course code (or name), unique among the synced courses. */
export function courseFolders(courses: CanvasCourse[]): Map<number, string> {
  const out = new Map<number, string>();
  const used = new Set<string>();
  for (const c of courses) {
    let name = safeName(c.course_code || c.name, 60);
    if (used.has(name.toLowerCase())) name = safeName(`${name} ${c.id}`, 60);
    used.add(name.toLowerCase());
    out.set(c.id, name);
  }
  return out;
}

// ---------------------------------------------------------------------------- reading a course

interface CourseData {
  course: CanvasCourse;
  assignments: CanvasAssignment[];
  groups: CanvasAssignmentGroup[];
  modules: CanvasModule[];
  files: CanvasFile[] | null;
  folders: CanvasFolder[];
  pages: CanvasPage[];
  events: CanvasEvent[];
  announcements: CanvasAnnouncement[];
}

const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);
/** A course's pages, at most: those its list gives, then those found by following links. */
const MAX_PAGES = 80;

async function readCourse(client: CanvasClient, course: CanvasCourse, prev: CourseSnapshot | null): Promise<CourseData> {
  const id = course.id;
  const [full, assignments, groups, modules, files, folders, pageList, frontPage, events, announcements] = await Promise.all([
    client.getOptional<CanvasCourse>(`/courses/${id}`, { "include[]": ["syllabus_body", "term"] }),
    client.listOptional<CanvasAssignment>(`/courses/${id}/assignments`, { "include[]": ["submission"], order_by: "due_at" }),
    client.listOptional<CanvasAssignmentGroup>(`/courses/${id}/assignment_groups`),
    client.listOptional<CanvasModule>(`/courses/${id}/modules`, { "include[]": ["items"] }),
    client.listOptional<CanvasFile>(`/courses/${id}/files`),
    client.listOptional<CanvasFolder>(`/courses/${id}/folders`),
    client.listOptional<CanvasPage>(`/courses/${id}/pages`, { sort: "title" }),
    // The course's home page, when it's a page.
    client.getOptional<CanvasPage>(`/courses/${id}/front_page`),
    client.listOptional<CanvasEvent>("/calendar_events", { "context_codes[]": [`course_${id}`], type: "event", all_events: true }),
    client.listOptional<CanvasAnnouncement>("/announcements", {
      "context_codes[]": [`course_${id}`],
      start_date: isoDate(Date.now() - 365 * 86400_000),
      end_date: isoDate(Date.now() + 86400_000),
    }),
  ]);

  // Modules with many items don't include them; list those separately.
  const mods = modules ?? [];
  await Promise.all(
    mods
      .filter((m) => !m.items && (m.items_count ?? 0) > 0)
      .map(async (m) => {
        m.items = (await client.listOptional<CanvasModuleItem>(`/courses/${id}/modules/${m.id}/items`)) ?? [];
      }),
  );

  // Page bodies, unless unchanged since the last sync.
  const pages = await Promise.all(
    (pageList ?? []).map(async (p): Promise<CanvasPage> => {
      const old = prev?.pages.find((q) => q.url === p.url);
      if (old?.body != null && old.updated_at === p.updated_at) return { ...p, body: old.body };
      const fullPage = await client.getOptional<CanvasPage>(`/courses/${id}/pages/${encodeURIComponent(p.url)}`);
      return { ...p, body: fullPage?.body ?? "" };
    }),
  );

  // Pages the list didn't give: a course that hides its Pages tab gives no list, though each page
  // still opens. So also the home page, and the course's pages linked from it, the syllabus, modules,
  // assignments, events, announcements and the pages found so far.
  const seen = new Set(pages.map((p) => p.url));
  const queue: string[] = [];
  const follow = (url: string) => {
    if (!seen.has(url)) {
      seen.add(url);
      queue.push(url);
    }
  };
  const scan = (html: string | null | undefined) => linkedPageUrls(html, id).forEach(follow);
  const take = (p: CanvasPage) => {
    seen.add(p.url);
    if (pages.some((q) => q.url === p.url)) return;
    pages.push({ ...p, body: p.body ?? "" });
    scan(p.body);
  };
  pages.forEach((p) => scan(p.body));
  if (frontPage) take(frontPage);
  scan(full?.syllabus_body);
  for (const m of mods) for (const it of m.items ?? []) if (it.type === "Page" && it.page_url) follow(it.page_url);
  for (const a of assignments ?? []) scan(a.description);
  for (const e of events ?? []) scan(e.description);
  for (const a of announcements ?? []) scan(a.message);
  while (queue.length && pages.length < MAX_PAGES) {
    const batch = queue.splice(0, 8);
    const found = await Promise.all(batch.map((url) => client.getOptional<CanvasPage>(`/courses/${id}/pages/${encodeURIComponent(url)}`)));
    for (const p of found) if (p) take(p);
  }

  return {
    course: { ...course, ...(full ?? {}), term: full?.term ?? course.term },
    assignments: assignments ?? [],
    groups: groups ?? [],
    modules: mods,
    files,
    folders: folders ?? [],
    pages,
    events: (events ?? []).filter((e) => (e as { workflow_state?: string }).workflow_state !== "deleted"),
    announcements: announcements ?? [],
  };
}

// ---------------------------------------------------------------------------- where each file goes

interface PlannedFile extends SnapshotFile {
  url?: string;
}

/** Every file the course refers to, with where it appears and where it goes in the course folder. */
async function planFiles(client: CanvasClient, data: CourseData): Promise<Map<number, PlannedFile>> {
  const files = new Map<number, PlannedFile>();
  const folderPath = new Map<number, string>();
  for (const f of data.folders) folderPath.set(f.id, f.full_name.replace(/^course files\/?/i, ""));

  const add = (f: CanvasFile, place: string | null, fromFilesTab = false) => {
    let entry = files.get(f.id);
    if (!entry) {
      entry = {
        id: f.id,
        name: f.display_name || f.filename || `file-${f.id}`,
        contentType: f["content-type"] ?? "",
        size: f.size ?? 0,
        createdAt: ms(f.created_at),
        updatedAt: ms(f.modified_at ?? f.updated_at),
        locked: !!f.locked_for_user || (!f.url && !fromFilesTab),
        folder: null,
        places: [],
        path: null,
        url: f.url,
      };
      files.set(f.id, entry);
    }
    if (fromFilesTab) {
      entry.folder = f.folder_id != null ? (folderPath.get(f.folder_id) ?? "") : "";
      entry.url ??= f.url;
      if (!f.url && f.locked_for_user) entry.locked = true;
    }
    if (place && !entry.places.includes(place)) entry.places.push(place);
  };

  for (const f of data.files ?? []) add(f, null, true);

  // Files the Files tab didn't list (or all of them, when the tab is hidden): look each one up.
  const wanted: Array<{ id: number; place: string }> = [];
  for (const m of data.modules) {
    for (const it of m.items ?? []) if (it.type === "File" && it.content_id) wanted.push({ id: it.content_id, place: `Module: ${m.name}` });
  }
  for (const a of data.assignments) for (const id of linkedFileIds(a.description)) wanted.push({ id, place: `Assignment: ${a.name}` });
  for (const p of data.pages) for (const id of linkedFileIds(p.body)) wanted.push({ id, place: `Page: ${p.title}` });
  for (const id of linkedFileIds(data.course.syllabus_body)) wanted.push({ id, place: "Syllabus" });
  for (const a of data.announcements) {
    for (const id of [...linkedFileIds(a.message), ...(a.attachments ?? []).map((x) => x.id)]) wanted.push({ id, place: `Announcement: ${a.title}` });
  }
  for (const e of data.events) for (const id of linkedFileIds(e.description)) wanted.push({ id, place: `Calendar: ${e.title}` });

  // All at once: the client keeps the number in flight down. A course that hides its Files tab has
  // every file looked up here, on every sync.
  const missing = [...new Set(wanted.map((w) => w.id))].filter((id) => !files.has(id)).slice(0, 600);
  const found = new Map<number, CanvasFile>();
  await Promise.all(
    missing.map(async (id) => {
      const f = (await client.getOptional<CanvasFile>(`/courses/${data.course.id}/files/${id}`)) ?? (await client.getOptional<CanvasFile>(`/files/${id}`));
      if (f) found.set(id, f);
    }),
  );
  // Then in the order they were found, so a file's first place (which decides its folder) is the same
  // from one sync to the next.
  for (const w of wanted) {
    const known = files.get(w.id);
    if (known) {
      if (!known.places.includes(w.place)) known.places.push(w.place);
    } else {
      const f = found.get(w.id);
      if (f) add(f, w.place);
    }
  }

  // Choose each file's place in the course folder.
  const modulePos = new Map(data.modules.map((m, i) => [m.name, String(m.position ?? i + 1).padStart(2, "0")]));
  const taken = new Set<string>();
  for (const f of files.values()) {
    let dir: string;
    const first = f.places[0] ?? "";
    if (f.folder !== null) dir = safePath("Files", f.folder);
    else if (first.startsWith("Module: ")) {
      const name = first.slice(8);
      dir = safePath("Modules", `${modulePos.get(name) ?? "00"} ${name}`);
    } else if (first.startsWith("Assignment: ")) dir = safePath("Assignments", first.slice(12));
    else if (first.startsWith("Page: ")) dir = safePath("Pages", `${first.slice(6)} files`);
    else if (first === "Syllabus") dir = "Syllabus";
    else if (first.startsWith("Announcement: ")) dir = "Announcements";
    else dir = "Other";
    let rel = `${dir}/${safeName(f.name, 100)}`;
    if (taken.has(rel.toLowerCase())) rel = `${dir}/${safeName(numbered(f.name, f.id), 100)}`;
    taken.add(rel.toLowerCase());
    f.path = rel;
  }
  return files;
}

// ---------------------------------------------------------------------------- pages as HTML

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A course page as a standalone HTML file. Links to synced files and to the course's synced pages
 * (`pageUrls`) point at Cherry's copies, which open in Cherry; other links within Canvas point at
 * Canvas, and open in the browser like any other website.
 */
export function pageHtml(page: CanvasPage, course: CanvasCourse, files: Map<number, SnapshotFile>, canvasUrl: string, pageUrls: Set<string> = new Set()): string {
  const local = (id: string) => `/api/docs/${encodeURIComponent(id)}/content`;
  const body = (page.body ?? "")
    .replace(/(href|src)="([^"]*?\/files\/(\d+)[^"]*)"/g, (m, attr: string, _url: string, id: string) => {
      const f = files.get(Number(id));
      return f && f.path && !f.skipped && !f.locked ? `${attr}="${local(`f${id}`)}"` : m;
    })
    .replace(new RegExp(`href="(?:${escapeRegExp(canvasUrl)})?/courses/${course.id}/pages/([^"?#/]+)[^"]*"`, "g"), (m, url: string) => {
      let slug = url;
      try {
        slug = decodeURIComponent(url);
      } catch {
        // keep it as written
      }
      return pageUrls.has(slug) ? `href="${local(`p${course.id}:${slug}`)}"` : m;
    })
    // Canvas writes its own links without its address; the copy isn't on Canvas, so give them it.
    .replace(/(href|src)="\/(?!\/|api\/docs\/)/g, `$1="${canvasUrl}/`);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(page.title)}</title>
<base target="_blank">
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-size: 15px; line-height: 1.6; color: #1c2230; background: #fff; max-width: 860px; margin: 0 auto; padding: 28px 32px 60px; }
  h1.page-title { font-size: 24px; margin: 0 0 4px; }
  .page-course { color: #5d6879; font-size: 13px; margin-bottom: 22px; }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; } td, th { border: 1px solid #e1e4ea; padding: 4px 8px; }
  a { color: #c92a2a; }
  pre, code { font-family: Consolas, monospace; background: #f3f4f7; }
</style></head>
<body><h1 class="page-title">${esc(page.title)}</h1><div class="page-course">${esc(course.name)}</div>
${body}
</body></html>
`;
}

// ---------------------------------------------------------------------------- the sync

const VIDEO = /^(video|audio)\//;

function skipReason(f: PlannedFile, s: Settings): string | null {
  if (f.locked) return "Locked on Canvas";
  const t = docTypeOf(f.name, f.contentType);
  if (s.skipVideos && (VIDEO.test(f.contentType) || t === "video" || t === "audio")) return "Video or audio (skipped; you can change this in Settings)";
  if (f.size > s.maxFileMb * 1024 * 1024) return `Larger than ${s.maxFileMb} MB (you can change the limit in Settings)`;
  return null;
}

/** Runs `fn` on each item with at most `n` at a time. */
async function eachLimit<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

export async function runSync(job: Job, s: Settings, root: string): Promise<SyncReport> {
  const report: SyncReport = { startedAt: Date.now(), finishedAt: 0, ok: false, courses: [] };
  try {
    const client = canvasClient(s, job.signal);
    job.status("Finding your courses…");
    const courses = await coursesToSync(client, s);
    if (!courses.length) throw new Error("No courses to sync. Choose some in Settings.");
    const folders = courseFolders(courses);

    // 1. Read every course, all at once (the client keeps the number of requests in flight down).
    type Plan = { data: CourseData; files: Map<number, PlannedFile>; prev: CourseSnapshot | null; rep: SyncCourseReport };
    job.status(courses.length === 1 ? `Reading ${courses[0].name}…` : `Reading ${courses.length} courses…`);
    job.progress(0, courses.length, "Reading courses");
    let read = 0;
    const results = await Promise.all(
      courses.map(async (course): Promise<Plan | null> => {
        const rep: SyncCourseReport = { id: course.id, name: course.name, files: 0, added: [], updated: [], skipped: [], errors: [] };
        report.courses.push(rep);
        try {
          const prev = readSnapshot(course.id);
          const data = await readCourse(client, course, prev);
          const files = await planFiles(client, data);
          return { data, files, prev, rep };
        } catch (err) {
          if (job.signal.aborted) throw err;
          rep.errors.push((err as Error).message);
          return null;
        } finally {
          job.progress(++read, courses.length, course.name);
        }
      }),
    );
    const plans = results.filter((p): p is Plan => p !== null);

    // 2. Download what's new or changed.
    const downloads: Array<{ f: PlannedFile; dest: string; rep: SyncCourseReport; isNew: boolean }> = [];
    for (const { data, files, prev, rep } of plans) {
      const base = path.join(root, folders.get(data.course.id)!);
      for (const f of files.values()) {
        const reason = skipReason(f, s);
        if (reason) {
          f.skipped = reason;
          if (!f.locked) rep.skipped.push({ name: f.name, reason });
          continue;
        }
        rep.files++;
        const dest = path.join(base, ...f.path!.split("/"));
        const old = prev?.files[f.id];
        const oldAbs = old?.path ? path.join(root, ...old.path.split("/")) : null;
        if (old && oldAbs && !old.skipped && old.updatedAt === f.updatedAt && old.size === f.size && fs.existsSync(oldAbs)) {
          // Unchanged; move it if its place changed (renamed module, a file now listed in the Files tab…).
          if (path.resolve(oldAbs) !== path.resolve(dest)) {
            try {
              fs.mkdirSync(path.dirname(dest), { recursive: true });
              fs.renameSync(oldAbs, dest);
            } catch {
              // Couldn't move it (open in another app?): download it to the new place instead.
              if (f.url) downloads.push({ f, dest, rep, isNew: false });
              else f.path = old.path!.split("/").slice(1).join("/");
            }
          }
          continue;
        }
        if (!f.url) {
          f.skipped = "Canvas gave no download link";
          rep.skipped.push({ name: f.name, reason: f.skipped });
          rep.files--;
          continue;
        }
        downloads.push({ f, dest, rep, isNew: !old || !oldAbs || !fs.existsSync(oldAbs) });
      }
    }

    let done = 0;
    job.progress(0, downloads.length, "Downloading");
    if (downloads.length) job.status(`Downloading ${downloads.length} file${downloads.length === 1 ? "" : "s"}…`);
    await eachLimit(downloads, 6, async (d) => {
      if (job.signal.aborted) return;
      try {
        await client.download(d.f.url!, d.dest);
        (d.isNew ? d.rep.added : d.rep.updated).push(d.f.path!);
      } catch (err) {
        if (job.signal.aborted) return;
        d.f.skipped = `Download failed: ${(err as Error).message}`;
        d.rep.errors.push(`${d.f.name}: ${(err as Error).message}`);
      }
      job.progress(++done, downloads.length, d.f.name);
    });
    if (job.signal.aborted) throw new Error("Cancelled");

    // 3. Save pages and what the sync found.
    for (const { data, files } of plans) {
      const base = path.join(root, folders.get(data.course.id)!);
      const taken = new Set<string>();
      const pageUrls = new Set(data.pages.map((p) => p.url));
      for (const p of data.pages) {
        let rel = `Pages/${safeName(p.title, 90)}.html`;
        if (taken.has(rel.toLowerCase())) rel = `Pages/${safeName(`${p.title} (${p.url})`, 90)}.html`;
        taken.add(rel.toLowerCase());
        p.path = `${folders.get(data.course.id)}/${rel}`;
        try {
          fs.mkdirSync(path.join(base, "Pages"), { recursive: true });
          fs.writeFileSync(path.join(base, ...rel.split("/")), pageHtml(p, data.course, files, s.canvasUrl, pageUrls));
        } catch (err) {
          p.path = null;
          report.courses.find((r) => r.id === data.course.id)?.errors.push(`Page ${p.title}: ${(err as Error).message}`);
        }
      }
      const snapshotFiles: Record<string, SnapshotFile> = {};
      for (const f of files.values()) {
        const { url: _url, ...rest } = f;
        snapshotFiles[f.id] = {
          ...rest,
          path: f.path ? `${folders.get(data.course.id)}/${f.path}` : null,
          canvasUrl: `${s.canvasUrl}/courses/${data.course.id}/files/${f.id}`,
        };
      }
      writeSnapshot({
        course: data.course,
        syncedAt: Date.now(),
        assignments: data.assignments.map(trimAssignment),
        groups: data.groups.map((g) => ({ id: g.id, name: g.name })),
        modules: data.modules.map((m) => ({ id: m.id, name: m.name, position: m.position, items: (m.items ?? []).map(trimItem) })),
        events: data.events.map((e) => ({
          id: e.id,
          title: e.title,
          start_at: e.start_at,
          end_at: e.end_at,
          all_day: e.all_day,
          description: e.description,
          location_name: e.location_name,
          html_url: e.html_url,
        })),
        announcements: data.announcements.slice(0, 80).map((a) => ({ id: a.id, title: a.title, message: a.message, posted_at: a.posted_at, html_url: a.html_url })),
        pages: data.pages.map((p) => ({ url: p.url, title: p.title, created_at: p.created_at, updated_at: p.updated_at, body: p.body, html_url: p.html_url, path: p.path })),
        files: snapshotFiles,
        filesTab: data.files !== null,
      });
    }
    report.ok = report.courses.every((c) => c.errors.length === 0);
    return report;
  } catch (err) {
    if (job.signal.aborted) report.cancelled = true;
    else report.error = (err as Error).message;
    throw err;
  } finally {
    report.finishedAt = Date.now();
    writeLastSync(report);
  }
}

const trimAssignment = (a: CanvasAssignment): CanvasAssignment => ({
  id: a.id,
  name: a.name,
  description: a.description,
  due_at: a.due_at,
  lock_at: a.lock_at,
  unlock_at: a.unlock_at,
  points_possible: a.points_possible,
  submission_types: a.submission_types,
  html_url: a.html_url,
  assignment_group_id: a.assignment_group_id,
  is_quiz_assignment: a.is_quiz_assignment,
  external_tool_tag_attributes: a.external_tool_tag_attributes ? { url: a.external_tool_tag_attributes.url } : null,
  locked_for_user: a.locked_for_user,
  submission: a.submission
    ? {
        submitted_at: a.submission.submitted_at,
        workflow_state: a.submission.workflow_state,
        excused: a.submission.excused,
        missing: a.submission.missing,
        late: a.submission.late,
        score: a.submission.score,
        grade: a.submission.grade,
        attempt: a.submission.attempt,
      }
    : null,
});

const trimItem = (it: CanvasModuleItem): CanvasModuleItem => ({
  id: it.id,
  title: it.title,
  type: it.type,
  indent: it.indent,
  content_id: it.content_id,
  html_url: it.html_url,
  page_url: it.page_url,
  external_url: it.external_url,
});
