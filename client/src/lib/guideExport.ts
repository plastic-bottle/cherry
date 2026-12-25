// A study guide as one web page that needs nothing else: the guide as it's drawn (diagrams and math
// already rendered, its answers still folded in <details>), with the app's styles and the math fonts
// inside the file, so it opens in any browser, offline, and looks as it does in Cherry.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The page, from the guide's rendered content (`.guide-content`, its diagrams drawn). */
export async function guideWebPage(title: string, content: HTMLElement): Promise<string> {
  const css = await stylesInline();
  // References to the guide's statements open them only in the app.
  const copy = content.cloneNode(true) as HTMLElement;
  for (const ref of copy.querySelectorAll(".stmt-ref")) ref.replaceWith(...ref.childNodes);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
${css}
html, body { height: auto; background: #fff; }
</style>
</head>
<body class="light-theme">
<div class="print-root light-theme"><article class="guide-page light-theme"><div class="guide-content">${copy.innerHTML}</div></article></div>
</body>
</html>
`;
}

/** The page's style sheets as one, with what they load (the math fonts) written into it. */
async function stylesInline(): Promise<string> {
  const rules: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue; // another site's sheet
    }
    const base = sheet.href ?? location.href;
    for (const rule of Array.from(list)) {
      // A font in one format is enough: woff2, which every current browser reads.
      const text = rule instanceof CSSFontFaceRule ? woff2Only(rule.cssText) : rule.cssText;
      rules.push(text.replace(/url\((["']?)([^"')]+)\1\)/g, (m, _q: string, url: string) => (url.startsWith("data:") ? m : `url("${new URL(url, base).href}")`)));
    }
  }
  const css = rules.join("\n");
  const urls = [...new Set([...css.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]).filter((u) => !u.startsWith("data:")))];
  const inside = new Map(await Promise.all(urls.map(async (u) => [u, await dataUrl(u)] as const)));
  return css.replace(/url\("([^"]+)"\)/g, (m, url: string) => {
    const d = inside.get(url);
    return d ? `url("${d}")` : m;
  });
}

function woff2Only(fontFace: string): string {
  return fontFace.replace(/src:\s*([^;]+);/, (m, src: string) => {
    const woff2 = src.split(/,(?=\s*url\()/).find((s) => /format\(["']?woff2["']?\)/.test(s));
    return woff2 ? `src: ${woff2.trim()};` : m;
  });
}

async function dataUrl(url: string): Promise<string | null> {
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** Saves `text` as a file the user downloads. */
export function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A file name from a title, without the characters Windows doesn't allow ("Midterm 2: Compactness" → "Midterm 2 - Compactness"). */
export const fileNameOf = (title: string, ext: string) =>
  `${
    title
      .replace(/\s*:\s*/g, " - ")
      .replace(/[\\/*?"<>|]+/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "Study guide"
  }.${ext}`;
