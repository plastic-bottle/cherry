// The library the client shows: each synced course's documents (files and pages), its modules in
// Canvas's order, and its external links. Also finds a document's file on disk, and its text for the AI.
import fs from "node:fs";
import path from "node:path";
import { NotFoundError } from "../core/server/http.ts";
import { isInside } from "../core/server/jsonStore.ts";
import { readZip } from "../core/server/unzip.ts";
import type { CourseSnapshot } from "../shared/canvas.ts";
import { docKind } from "../shared/docKinds.ts";
import { docTypeOf } from "../shared/docs.ts";
import { moduleTitles } from "../shared/fileLinks.ts";
import { decodeEntities, htmlToText } from "../shared/html.ts";
import type { Doc, Library, LibraryCourse, ModuleView } from "../shared/types.ts";
import { getSettings, syncDir } from "./settings.ts";
import { listGuides, readSnapshots } from "./store.ts";

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || null : null);

/**
 * Where a document belongs, for grouping: its first module (in Canvas's order), else its folder in
 * the Files tab, else where it's linked from.
 */
function groupOf(s: CourseSnapshot, places: string[]): { group: string; groupOrder: number } {
  const modules = places.filter((p) => p.startsWith("Module: ")).map((p) => p.slice(8));
  const idx = modules.map((m) => s.modules.findIndex((x) => x.name === m)).filter((i) => i >= 0);
  if (idx.length) {
    const i = Math.min(...idx);
    return { group: s.modules[i].name, groupOrder: i };
  }
  const first = places[0] ?? "Other";
  return { group: first.replace(/^Files: /, "Files › "), groupOrder: 1000 };
}

export function courseDocs(s: CourseSnapshot): Doc[] {
  const docs: Doc[] = [];
  const titles = moduleTitles(s);
  for (const f of Object.values(s.files)) {
    const t = (titles.get(f.id) ?? []).filter((x) => x !== f.name);
    const places = f.folder !== null ? [`Files: ${f.folder || "(top)"}`, ...f.places] : f.places;
    docs.push({
      titles: t,
      docKind: docKind([f.name, ...t], [...f.places, f.folder ?? ""]),
      ...groupOf(s, places),
      id: `f${f.id}`,
      courseId: s.course.id,
      kind: "file",
      name: f.name,
      path: f.skipped || f.locked ? null : f.path,
      location: f.path,
      type: docTypeOf(f.name, f.contentType),
      size: f.size,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
      canvasUrl: f.canvasUrl ?? null,
      places,
      skipped: f.locked ? "Locked on Canvas" : f.skipped,
    });
  }
  for (const p of s.pages) {
    const inModules = s.modules.filter((m) => (m.items ?? []).some((it) => it.type === "Page" && it.page_url === p.url)).map((m) => `Module: ${m.name}`);
    docs.push({
      titles: [],
      docKind: docKind([p.title], inModules.map((m) => m.slice(8))),
      ...groupOf(s, inModules.length ? inModules : ["Pages"]),
      id: `p${s.course.id}:${p.url}`,
      courseId: s.course.id,
      kind: "page",
      name: p.title,
      path: p.path ?? null,
      location: p.path ?? null,
      type: "html",
      size: p.body?.length ?? 0,
      createdAt: ms(p.created_at),
      updatedAt: ms(p.updated_at),
      canvasUrl: p.html_url ?? null,
      places: ["Pages"],
    });
  }
  return docs;
}

function modulesOf(s: CourseSnapshot): ModuleView[] {
  return s.modules.map((m) => ({
    id: m.id,
    name: m.name,
    items: (m.items ?? []).map((it) => {
      const docId =
        it.type === "File" && it.content_id && s.files[it.content_id]
          ? `f${it.content_id}`
          : it.type === "Page" && it.page_url && s.pages.some((p) => p.url === it.page_url)
            ? `p${s.course.id}:${it.page_url}`
            : undefined;
      return { title: it.title, type: it.type, indent: it.indent ?? 0, docId, url: it.external_url ?? it.html_url };
    }),
  }));
}

export function buildLibrary(): Library {
  const settings = getSettings();
  const snaps = readSnapshots(settings.courseIds);
  const courses: LibraryCourse[] = snaps.map((s, i) => ({
    id: s.course.id,
    name: s.course.name,
    code: s.course.course_code,
    color: i,
    syncedAt: s.syncedAt,
    canvasUrl: settings.canvasUrl ? `${settings.canvasUrl}/courses/${s.course.id}` : null,
    docs: courseDocs(s),
    modules: modulesOf(s),
    links: s.modules.flatMap((m) =>
      (m.items ?? []).filter((it) => it.type === "ExternalUrl" && it.external_url).map((it) => ({ title: it.title, url: it.external_url!, place: `Module: ${m.name}` })),
    ),
  }));
  return { syncDir: syncDir(settings), courses, guides: listGuides() };
}

/** A document by id, with its file's absolute path (null when it isn't on disk). */
export function findDoc(id: string): { doc: Doc; abs: string | null; snapshot: CourseSnapshot } {
  for (const s of readSnapshots(getSettings().courseIds)) {
    const doc = courseDocs(s).find((d) => d.id === id);
    if (!doc) continue;
    const root = syncDir();
    const abs = doc.path ? path.join(root, ...doc.path.split("/")) : null;
    if (abs && !isInside(root, abs)) throw new NotFoundError("No such document");
    return { doc, abs: abs && fs.existsSync(abs) ? abs : null, snapshot: s };
  }
  throw new NotFoundError("No such document");
}

// ---------------------------------------------------------------------------- text of Office files and pages

const xmlText = (xml: string, para: RegExp, run: RegExp) =>
  xml
    .split(para)
    .map((p) => [...p.matchAll(run)].map((m) => decodeEntities(m[1])).join(""))
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n");

/** The text of a .docx or .pptx file (slides numbered, with speaker notes). */
export function officeText(abs: string): string {
  const buf = fs.readFileSync(abs);
  if (/\.docx$/i.test(abs)) {
    const doc = readZip(buf, (n) => n === "word/document.xml").get("word/document.xml");
    if (!doc) throw new Error("This .docx has no document.");
    return xmlText(doc.toString("utf8"), /<\/w:p>/, /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g);
  }
  if (/\.pptx$/i.test(abs)) {
    const entries = readZip(buf, (n) => /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(n));
    const num = (n: string) => Number(/(\d+)\.xml$/.exec(n)![1]);
    const slides = [...entries.keys()].filter((n) => n.startsWith("ppt/slides/")).sort((a, b) => num(a) - num(b));
    return slides
      .map((name) => {
        const text = xmlText(entries.get(name)!.toString("utf8"), /<\/a:p>/, /<a:t>([^<]*)<\/a:t>/g);
        const notesXml = entries.get(`ppt/notesSlides/notesSlide${num(name)}.xml`);
        const notes = notesXml ? xmlText(notesXml.toString("utf8"), /<\/a:p>/, /<a:t>([^<]*)<\/a:t>/g).replace(/^\d+$/m, "").trim() : "";
        return `Slide ${num(name)}\n${text}${notes ? `\n\nSpeaker notes:\n${notes}` : ""}`;
      })
      .join("\n\n");
  }
  throw new Error("Only .docx and .pptx files can be read as text.");
}

/** A document's text, for documents the AI can't open directly (Office files, pages). */
export function docText(id: string): string {
  const { doc, abs, snapshot } = findDoc(id);
  if (doc.kind === "page") {
    const page = snapshot.pages.find((p) => `p${snapshot.course.id}:${p.url}` === id);
    return `${doc.name}\n\n${htmlToText(page?.body)}`;
  }
  if (!abs) throw new NotFoundError("The file isn't synced.");
  if (doc.type === "office") return officeText(abs);
  if (doc.type === "html") return htmlToText(fs.readFileSync(abs, "utf8"));
  return fs.readFileSync(abs, "utf8");
}
