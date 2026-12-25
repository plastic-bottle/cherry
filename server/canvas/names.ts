// Turning Canvas names (courses, modules, files) into safe file and folder names.

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** One path component, safe on Windows, macOS and Linux, at most `max` characters. */
export function safeName(raw: string, max = 80): string {
  let s = raw
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  if (s.length > max) {
    // Keep the extension when shortening a file name.
    const ext = /\.[a-z0-9]{1,6}$/i.exec(s)?.[0] ?? "";
    s = s.slice(0, max - ext.length).trimEnd() + ext;
  }
  if (!s) s = "Untitled";
  if (RESERVED.test(s)) s = `_${s}`;
  return s;
}

/** A relative path of safe components, with forward slashes. */
export function safePath(...parts: string[]): string {
  return parts
    .flatMap((p) => p.split("/"))
    .filter((p) => p.trim())
    .map((p) => safeName(p))
    .join("/");
}

/** `name` with " (n)" before its extension. */
export function numbered(name: string, n: number | string): string {
  const m = /^(.*?)(\.[a-z0-9]{1,6})?$/i.exec(name)!;
  return `${m[1]} (${n})${m[2] ?? ""}`;
}
