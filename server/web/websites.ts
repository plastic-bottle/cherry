// Course websites as a source of deadlines.
//
// A website is read one of two ways:
// - Its calendar feed (iCalendar), when it has one: read exactly, no AI. The feed is found on the
//   page given, or on the pages it links to that look like a calendar or schedule (py.example.edu/fall26
//   has none on its front page, but its Calendar page names calendar?ics=1).
// - Otherwise its pages (the one given, and its schedule-like pages), as text: the AI reads them
//   when they change (server/ai/webPages.ts) and the deadlines it finds are kept here.
// Each sync reads them again; a feed's items are replaced, a page's are kept until the AI rereads it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson } from "../../core/server/jsonStore.ts";
import { BadRequestError, NotFoundError } from "../../core/server/http.ts";
import type { Job } from "../../core/server/jobs.ts";
import { htmlToText } from "../../shared/html.ts";
import { isIcs, parseIcs, type IcsCalendar } from "../../shared/ics.ts";
import type { WebSource, WebState, WebsiteInfo } from "../../shared/types.ts";
import { feedItems, siteName, webTodoItems } from "../../shared/webItems.ts";
import { WEBSITES_DIR } from "../paths.ts";
import { getSettings, setWebSources } from "../settings.ts";
import { readSnapshots } from "../store.ts";

const UA = "Mozilla/5.0 (compatible; Cherry/0.1; personal course to-do list)";
const MAX_BYTES = 5 * 1024 * 1024;
const PAGE_CHARS = 30_000;
const ALL_PAGES_CHARS = 90_000;
const MAX_SCHEDULE_PAGES = 5;

export interface Page {
  url: string;
  title: string;
  text: string;
}

const emptyState = (): WebState => ({ kind: null, feedUrl: null, pages: [], title: null, checkedAt: null, error: null, pageHash: null, readHash: null, items: [] });
const stateFile = (id: string) => path.join(WEBSITES_DIR, `${id}.json`);
const pagesFile = (id: string) => path.join(WEBSITES_DIR, `${id}.pages.json`);

export const readWebState = (id: string): WebState => ({ ...emptyState(), ...readJson<Partial<WebState>>(stateFile(id), {}) });
export const writeWebState = (id: string, s: WebState) => writeJson(stateFile(id), s);
export const readPages = (id: string): Page[] => readJson<Page[]>(pagesFile(id), []);

export const webSources = (): WebSource[] => getSettings().webSources ?? [];

/** The name the website's items show as their course: the Canvas course's code, or the name given. */
export function courseLabel(source: WebSource): string {
  if (source.courseId === null) return source.courseName;
  return readSnapshots([source.courseId])[0]?.course.course_code ?? source.courseName;
}

// ---------------------------------------------------------------------------- fetching

/** "py.example.edu/fall26", "webcal://…" → an https address. */
export function normalizeUrl(raw: string): string {
  let s = raw.trim();
  if (/^webcal:\/\//i.test(s)) s = s.replace(/^webcal:/i, "https:");
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  const u = new URL(s);
  if (!u.hostname.includes(".") && u.hostname !== "localhost") throw new Error("not a web address");
  u.hash = "";
  return u.toString();
}

async function get(url: string): Promise<{ url: string; status: number; text: string }> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/calendar, text/html;q=0.9, */*;q=0.5" },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) throw new Error(`${url} is larger than 5 MB`);
  return { url: res.url || url, status: res.status, text: new TextDecoder().decode(buf) };
}

function problemOf(url: string, status: number): string {
  const site = siteName(url);
  if (status === 401 || status === 403) return `${site} answered ${status}: the page may need you to log in, which the app can't do. Look for a public calendar feed or schedule page instead.`;
  if (status === 404) return `${site} has no page at that address (404).`;
  return `${site} answered ${status}.`;
}

const FEED_HINT = /\.ics\b|[?&](ics|ical)(=|&|$)|\/ical\/|^webcal:|format=ic(s|al)|text\/calendar/i;
const SCHEDULE = /\b(calendar|schedule|syllabus|deadlines?|due\s+dates?|assignments?|problem\s*sets?|psets?|homeworks?|hws?|labs?|readings?|exams?|quizzes|course\s+info)\b/i;

const titleOf = (html: string) => htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").trim();

function resolve(href: string, base: string): string | null {
  try {
    const u = new URL(href.replace(/^webcal:/i, "https:"), base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/** Addresses on a page that look like calendar feeds: links, and addresses written out as text. */
export function feedCandidates(html: string, base: string): string[] {
  const found: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    if (/text\/calendar/i.test(m[0])) {
      const href = /href\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
      if (href) found.push(href);
    }
  }
  for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) if (FEED_HINT.test(m[1])) found.push(m[1]);
  const text = html.replace(/&amp;/g, "&");
  for (const m of text.matchAll(/(?:https?|webcal):\/\/[^\s"'<>()]+/gi)) if (FEED_HINT.test(m[0])) found.push(m[0].replace(/[.,;]+$/, ""));
  return [...new Set(found.map((h) => resolve(h, base)).filter((u): u is string => !!u))];
}

/** The page's links on the same site that look like a schedule, calendar, assignments or exams page. */
export function scheduleLinks(html: string, base: string): Array<{ url: string; text: string }> {
  const host = new URL(base).host;
  const self = resolve(base, base);
  const out = new Map<string, string>();
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = resolve(m[1], base);
    const text = htmlToText(m[2]).replace(/\s+/g, " ").trim();
    if (!url || url === self || out.has(url)) continue;
    const u = new URL(url);
    if (u.host !== host || /\.(pdf|zip|png|jpe?g|gif|svg|py|txt|docx?|pptx?)$/i.test(u.pathname) || /log\s*-?in|logout|sign\s*in/i.test(url + text)) continue;
    if (SCHEDULE.test(text) || SCHEDULE.test(decodeURIComponent(u.pathname).replace(/[/_-]+/g, " "))) out.set(url, text);
  }
  return [...out].map(([url, text]) => ({ url, text }));
}

function pageText(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return htmlToText(body.replace(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi, "")).slice(0, PAGE_CHARS);
}

type Found = { kind: "feed"; feedUrl: string; cal: IcsCalendar } | { kind: "page"; pages: Page[]; title: string | null };

async function tryFeed(url: string): Promise<{ feedUrl: string; cal: IcsCalendar } | null> {
  try {
    const r = await get(url);
    return r.status < 400 && isIcs(r.text) ? { feedUrl: url, cal: parseIcs(r.text) } : null;
  } catch {
    return null;
  }
}

/** Finds the website's calendar feed, or else reads its pages. */
export async function discover(start: string): Promise<Found> {
  const first = await get(start).catch((err: Error) => {
    throw new Error(`Couldn't reach ${siteName(start)}: ${err.message}`);
  });
  if (first.status >= 400) throw new Error(problemOf(start, first.status));
  if (isIcs(first.text)) return { kind: "feed", feedUrl: start, cal: parseIcs(first.text) };

  const tried = new Set<string>();
  const feedOn = async (html: string, base: string) => {
    for (const u of feedCandidates(html, base).slice(0, 4)) {
      if (tried.has(u)) continue;
      tried.add(u);
      const f = await tryFeed(u);
      if (f) return f;
    }
    return null;
  };
  const feed = await feedOn(first.text, first.url);
  if (feed) return { kind: "feed", ...feed };

  const pages: Page[] = [{ url: first.url, title: titleOf(first.text), text: pageText(first.text) }];
  let total = pages[0].text.length;
  for (const link of scheduleLinks(first.text, first.url).slice(0, MAX_SCHEDULE_PAGES)) {
    try {
      const r = await get(link.url);
      if (r.status >= 400) continue;
      if (isIcs(r.text)) return { kind: "feed", feedUrl: link.url, cal: parseIcs(r.text) };
      const f = await feedOn(r.text, r.url);
      if (f) return { kind: "feed", ...f };
      const text = pageText(r.text).slice(0, Math.max(0, ALL_PAGES_CHARS - total));
      if (!text) continue;
      pages.push({ url: r.url, title: titleOf(r.text) || link.text, text });
      total += text.length;
    } catch {
      // a page that can't be read is left out
    }
  }
  return { kind: "page", pages, title: pages[0].title || null };
}

// ---------------------------------------------------------------------------- updating

const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Reads the website again: its feed's deadlines, or its pages for the AI. */
export async function updateWebsite(source: WebSource): Promise<WebState> {
  const prev = readWebState(source.id);
  const now = Date.now();
  let next: WebState;
  try {
    let found: Found | null = null;
    if (prev.kind === "feed" && prev.feedUrl) {
      const f = await tryFeed(prev.feedUrl);
      if (f) found = { kind: "feed", ...f };
    }
    found ??= await discover(normalizeUrl(source.url));
    if (found.kind === "feed") {
      const items = feedItems(found.cal, courseLabel(source));
      next = { ...emptyState(), kind: "feed", feedUrl: found.feedUrl, title: found.cal.name ?? siteName(source.url), checkedAt: now, items };
      fs.rmSync(pagesFile(source.id), { force: true });
    } else {
      fs.mkdirSync(WEBSITES_DIR, { recursive: true });
      writeJson(pagesFile(source.id), found.pages);
      const pageHash = hashOf(found.pages.map((p) => `${p.url}\n${p.text}`).join("\n\n"));
      next = {
        ...emptyState(),
        kind: "page",
        pages: found.pages.map((p) => p.url),
        title: found.title ?? siteName(source.url),
        checkedAt: now,
        pageHash,
        readHash: prev.kind === "page" ? prev.readHash : null,
        items: prev.kind === "page" ? prev.items : [],
      };
    }
  } catch (err) {
    next = { ...prev, checkedAt: now, error: (err as Error).message };
  }
  writeWebState(source.id, next);
  return next;
}

/** Reads every website again (part of a sync). A website that fails keeps what was read before. */
export async function updateWebsites(job?: Job): Promise<void> {
  for (const s of webSources()) {
    job?.status(`Reading ${siteName(s.url)}…`);
    await updateWebsite(s);
  }
}

// ---------------------------------------------------------------------------- adding, removing, listing

export async function addWebsite(body: { url?: unknown; courseId?: unknown; courseName?: unknown }): Promise<WebsiteInfo> {
  if (typeof body.url !== "string" || !body.url.trim()) throw new BadRequestError("Enter the website's address.");
  let url: string;
  try {
    url = normalizeUrl(body.url);
  } catch {
    throw new BadRequestError(`“${body.url}” isn't a web address.`);
  }
  const courseId = typeof body.courseId === "number" && Number.isInteger(body.courseId) ? body.courseId : null;
  const courseName = typeof body.courseName === "string" ? body.courseName.trim().slice(0, 40) : "";
  if (courseId === null && !courseName) throw new BadRequestError("Choose its course, or give it a name (like 1.234).");
  const list = webSources();
  if (list.some((s) => s.url === url)) throw new BadRequestError("That website is already on the list.");
  const source: WebSource = { id: crypto.randomBytes(4).toString("hex"), url, courseId, courseName: courseName || courseLabel({ id: "", url, courseId, courseName, addedAt: 0 }), addedAt: Date.now() };
  setWebSources([...list, source]);
  await updateWebsite(source);
  return websiteInfo(source);
}

export function removeWebsite(id: string) {
  const list = webSources();
  if (!list.some((s) => s.id === id)) throw new NotFoundError("No such website.");
  setWebSources(list.filter((s) => s.id !== id));
  fs.rmSync(stateFile(id), { force: true });
  fs.rmSync(pagesFile(id), { force: true });
}

export function websiteInfo(source: WebSource): WebsiteInfo {
  const state = readWebState(source.id);
  return {
    source,
    state,
    deadlines: webTodoItems(source, state).filter((i) => !i.hidden).length,
    unread: state.kind === "page" && state.pageHash !== null && state.pageHash !== state.readHash,
  };
}

export const listWebsites = (): WebsiteInfo[] => webSources().map(websiteInfo);

/** Every website's items, as to-do items. */
export const webItemsForTodo = () => webSources().flatMap((s) => webTodoItems(s, readWebState(s.id)));
