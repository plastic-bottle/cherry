// Deadlines from course websites: a calendar feed's events as website items, and website items as
// to-do items.
//
// A feed's titles are often terse ("1.234 W0 Reading Due") with the thing's name in the description
// ("Environment Model"), so an item's title is the event's, without the course number in front (the
// item's course tag shows it) or a trailing "Due", plus that name: "W0 Reading: Environment Model".
import { textLinks } from "./html.ts";
import type { IcsCalendar, IcsEvent } from "./ics.ts";
import { classifyFeedEvent } from "./todoRules.ts";
import type { TodoItem, WebItem, WebSource, WebState } from "./types.ts";

const DAY = 86400_000;

/** A short, stable hash (FNV-1a), for item ids. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export const webItemId = (sourceId: string, uid: string) => `w${sourceId}-${shortHash(uid)}`;

export function siteName(url: string): string {
  try {
    return new URL(url.replace(/^webcal:/i, "https:")).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The first word most titles share, when it looks like a course number ("1.234", "CS161"). */
function sharedCourseToken(summaries: string[]): string | null {
  const counts = new Map<string, number>();
  for (const s of summaries) {
    const first = s.trim().split(/\s+/)[0];
    if (first && /\d/.test(first)) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return best && best[1] >= Math.max(2, summaries.length * 0.6) ? best[0] : null;
}

function feedTitle(e: IcsEvent, prefixes: string[], deadline: boolean): string {
  let t = e.summary.trim();
  for (const p of prefixes) {
    if (p && t.toLowerCase().startsWith(`${p.toLowerCase()} `)) {
      t = t.slice(p.length).trim().replace(/^[-–—:·]\s*/, "");
      break;
    }
  }
  if (deadline) t = t.replace(/[\s:–—-]+due$/i, "").trim() || t;
  // The thing's name: a short line of the description that isn't a link or the title said again.
  const own = new Set(words(e.summary));
  const name = e.description
    .split("\n")
    .map((l) => l.trim())
    .find((l) => {
      if (!l || l.length > 80 || /^https?:\/\//i.test(l)) return false;
      const w = words(l);
      return w.length > 0 && w.filter((x) => own.has(x)).length / w.length < 0.5;
    });
  return name && !t.toLowerCase().includes(name.toLowerCase()) ? `${t}: ${name}` : t;
}

/** A calendar feed's events as website items, with the rules' view of which are deadlines. */
export function feedItems(cal: IcsCalendar, courseName: string): WebItem[] {
  const events = cal.events.filter((e) => e.summary);
  const prefixes = [courseName, sharedCourseToken(events.map((e) => e.summary)) ?? ""].filter(Boolean);
  return events.map((e) => {
    const { kind, hidden } = classifyFeedEvent(e.summary);
    return {
      uid: e.uid,
      title: feedTitle(e, prefixes, kind !== "event" && !hidden),
      kind,
      due: e.start,
      end: e.end !== null && e.end !== e.start ? e.end : null,
      allDay: e.allDay,
      url: e.url,
      location: e.location,
      description:
        e.description
          .split("\n")
          .map((l) => l.trim())
          .join("\n")
          .trim()
          .slice(0, 1500) || undefined,
      hidden: hidden ?? (e.start === null ? "No date" : null),
    };
  });
}

/** A website's items as to-do items. Ones already past when the website was added aren't listed. */
export function webTodoItems(source: WebSource, state: WebState): TodoItem[] {
  const site = siteName(source.url);
  return state.items.map((w) => {
    const ends = w.due === null ? null : w.due + (w.allDay ? DAY : 0);
    const hidden = w.hidden ?? (ends !== null && ends < source.addedAt ? "Already past when you added this website" : null);
    return {
      id: webItemId(source.id, w.uid),
      courseId: source.courseId,
      courseLabel: source.courseId === null ? source.courseName : undefined,
      title: w.title,
      kind: w.kind,
      due: w.due,
      end: w.end ?? null,
      allDay: w.allDay,
      location: w.location ?? null,
      url: w.url ?? w.page ?? source.url,
      method: "none",
      canvas: null,
      done: null,
      hidden: hidden ? { by: "rule", reason: hidden } : null,
      source: "web",
      descriptionText: w.description,
      // The addresses its description gives (the assignment's page), to open with a click.
      links: textLinks(w.description),
      web: { site, by: w.quote !== undefined ? "ai" : "feed" },
      found: w.quote !== undefined ? { where: w.page ? w.page.replace(/^https?:\/\/(www\.)?/, "") : site, quote: w.quote } : undefined,
    };
  });
}
