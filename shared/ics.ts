// Reading iCalendar feeds (.ics, RFC 5545): the calendar subscriptions course sites offer
// ("add these deadlines to your calendar"). Only what a to-do list needs: each event's id, title,
// description, link, place and start and end. Times in a named time zone are converted with the
// system's time-zone data; all-day events are midnight local time. A repeating event counts once.

export interface IcsEvent {
  uid: string;
  summary: string;
  description: string;
  url: string | null;
  location: string | null;
  start: number | null;
  end: number | null;
  allDay: boolean;
}

export interface IcsCalendar {
  name: string | null;
  events: IcsEvent[];
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Splits "NAME;PARAM=a;PARAM2="x:y":value" into its parts (quoted parameter values may hold : and ;). */
function parseLine(line: string): Prop | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const parts: string[] = [];
  let cur = "";
  quoted = false;
  for (const c of head) {
    if (c === '"') quoted = !quoted;
    if (c === ";" && !quoted) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: parts[0].toUpperCase(), params, value: line.slice(colon + 1) };
}

/** TEXT values: \n is a line break; \, \; \\ are the characters themselves. */
export function unescapeText(v: string): string {
  return v.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

// Outlook writes Windows time-zone names; the common ones, as IANA names.
const WINDOWS_ZONES: Record<string, string> = {
  "eastern standard time": "America/New_York",
  "central standard time": "America/Chicago",
  "mountain standard time": "America/Denver",
  "pacific standard time": "America/Los_Angeles",
  "gmt standard time": "Europe/London",
  "w. europe standard time": "Europe/Berlin",
  "romance standard time": "Europe/Paris",
  utc: "UTC",
};

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(tz: string): Intl.DateTimeFormat | null {
  if (!formatters.has(tz)) {
    let f: Intl.DateTimeFormat | null = null;
    // As written; a Windows name; or an old-style "/mozilla.org/…/America/New_York" path.
    for (const zone of [tz, WINDOWS_ZONES[tz.toLowerCase()], tz.replace(/^\/.*\/(?=[A-Za-z_]+\/[A-Za-z_]+$)/, "")]) {
      if (!zone) continue;
      try {
        f = new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          hourCycle: "h23",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        break;
      } catch {
        // not a time zone this system knows
      }
    }
    formatters.set(tz, f);
  }
  return formatters.get(tz)!;
}

/** How far the zone's wall clock is ahead of UTC at a moment (ms). */
function offsetAt(utc: number, f: Intl.DateTimeFormat): number {
  const p = Object.fromEntries(f.formatToParts(new Date(utc)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - utc;
}

/** The moment a wall-clock time in a time zone happens; null when the zone is unknown. */
export function zonedTime(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number | null {
  const f = formatterFor(tz);
  if (!f) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = wall - offsetAt(wall, f);
  // Near a daylight-saving change the offset at the guess can differ from the one at the answer.
  const second = wall - offsetAt(first, f);
  return second;
}

/** A DATE or DATE-TIME value as epoch ms, and whether it's a whole day. */
export function parseIcsDate(p: Prop): { at: number | null; allDay: boolean } {
  const v = p.value.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(v);
  if (!m) return { at: null, allDay: false };
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (p.params.VALUE === "DATE" || m[4] === undefined) return { at: new Date(y, mo - 1, d).getTime(), allDay: true };
  const [h, mi, s] = [+m[4], +m[5], +(m[6] ?? 0)];
  if (m[7]) return { at: Date.UTC(y, mo - 1, d, h, mi, s), allDay: false };
  const tz = p.params.TZID;
  const at = tz ? zonedTime(y, mo, d, h, mi, s, tz) : null;
  // A "floating" time, or a zone this system doesn't know: the computer's own time zone.
  return { at: at ?? new Date(y, mo - 1, d, h, mi, s).getTime(), allDay: false };
}

export function isIcs(text: string): boolean {
  return /^﻿?\s*BEGIN:VCALENDAR/i.test(text);
}

export function parseIcs(text: string): IcsCalendar {
  // Long lines are folded: a line break followed by a space or tab continues the line.
  const lines = text.replace(/\r\n[ \t]|\n[ \t]|\r[ \t]/g, "").split(/\r\n|\n|\r/);
  const events: IcsEvent[] = [];
  let name: string | null = null;
  let cur: Prop[] | null = null;
  let nested = 0; // components inside an event (alarms)
  for (const raw of lines) {
    if (!raw.trim()) continue;
    const p = parseLine(raw);
    if (!p) continue;
    if (p.name === "BEGIN") {
      if (p.value.toUpperCase() === "VEVENT" && !cur) cur = [];
      else if (cur) nested++;
      continue;
    }
    if (p.name === "END") {
      if (cur && nested > 0) nested--;
      else if (cur && p.value.toUpperCase() === "VEVENT") {
        const e = toEvent(cur);
        if (e) events.push(e);
        cur = null;
      }
      continue;
    }
    if (cur) {
      if (!nested) cur.push(p);
    } else if (p.name === "X-WR-CALNAME" || (p.name === "NAME" && !name)) {
      name = unescapeText(p.value).trim() || name;
    }
  }
  return { name, events };
}

function toEvent(props: Prop[]): IcsEvent | null {
  const get = (n: string) => props.find((p) => p.name === n);
  if ((get("STATUS")?.value ?? "").toUpperCase() === "CANCELLED") return null;
  const start = get("DTSTART") ? parseIcsDate(get("DTSTART")!) : { at: null, allDay: false };
  const end = get("DTEND") ? parseIcsDate(get("DTEND")!) : get("DUE") ? parseIcsDate(get("DUE")!) : null;
  const summary = unescapeText(get("SUMMARY")?.value ?? "").trim();
  const recurrence = get("RECURRENCE-ID")?.value;
  const uid = (get("UID")?.value ?? `${summary}|${start.at ?? ""}`) + (recurrence ? `@${recurrence}` : "");
  const url = get("URL")?.value.trim() || null;
  return {
    uid,
    summary,
    description: unescapeText(get("DESCRIPTION")?.value ?? "").trim(),
    url: url && /^https?:\/\//i.test(url) ? url : null,
    location: unescapeText(get("LOCATION")?.value ?? "").trim() || null,
    start: start.at,
    end: end?.at ?? null,
    allDay: start.allDay,
  };
}
