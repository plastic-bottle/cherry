import type { DocType } from "./types.ts";

const EXT: Record<string, DocType> = {
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  bmp: "image",
  html: "html",
  htm: "html",
  txt: "text",
  md: "text",
  csv: "text",
  tsv: "text",
  json: "text",
  tex: "text",
  bib: "text",
  py: "text",
  ipynb: "text",
  m: "text",
  r: "text",
  java: "text",
  c: "text",
  cpp: "text",
  h: "text",
  js: "text",
  ts: "text",
  sql: "text",
  lean: "text",
  docx: "office",
  pptx: "office",
  mp4: "video",
  mov: "video",
  m4v: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  mp3: "audio",
  m4a: "audio",
  wav: "audio",
  ogg: "audio",
};

export const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "";

export function docTypeOf(name: string, contentType = ""): DocType {
  const byExt = EXT[extOf(name)];
  if (byExt) return byExt;
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  if (contentType.startsWith("image/")) return "image";
  if (contentType === "application/pdf") return "pdf";
  if (contentType.startsWith("text/")) return "text";
  return "other";
}

/** Whether the AI can read a document of this type (directly, or as extracted text). */
export const aiReadable = (t: DocType) => t === "pdf" || t === "image" || t === "html" || t === "text" || t === "office";

/** Course colors, as hues; a course's `color` indexes this list. */
export const COURSE_HUES = [222, 152, 28, 330, 268, 188, 4, 95];

/** The name to show for a document: the title its module gives it (what Canvas shows), else its file name. */
export const displayName = (d: { name: string; titles?: string[] }) => d.titles?.[0] ?? d.name;

/** A synced document's full path, from the sync folder and its path in it, with the sync folder's separators. */
export function fullPath(syncDir: string, rel: string): string {
  const sep = syncDir.includes("\\") ? "\\" : "/";
  return [syncDir.replace(/[\\/]+$/, ""), ...rel.split("/")].join(sep);
}
