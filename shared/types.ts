// Types shared between the server and the browser client.
import type { AgentStats, Effort, JobInfo, ModelChoice } from "../core/shared/types.ts";
import type { CheckRecord } from "./aiCheck.ts";
import type { DocKind } from "./docKinds.ts";
import type { FileLink } from "./fileLinks.ts";
import type { WebLink } from "./html.ts";

export interface Settings {
  /** The school's Canvas address, e.g. https://canvas.school.edu */
  canvasUrl: string;
  /** A Canvas access token (Account → Settings → Approved integrations → New access token). */
  canvasToken: string;
  /** Canvas ids of the courses to sync; null until chosen (then the current term's courses sync). */
  courseIds: number[] | null;
  /** The Anthropic API key AI runs are billed to; empty: the ANTHROPIC_API_KEY environment variable, if set. */
  apiKey: string;
  /** Where synced files go; empty: data/files in the app folder. */
  syncDir: string;
  skipVideos: boolean;
  /** Files larger than this (in MB) aren't downloaded. */
  maxFileMb: number;
  model: string;
  effort: Effort;
  /** The last study-guide instructions, kept for next time. */
  guideNote: string;
  /** Ids of the quick asks ticked for study guides (see GUIDE_ASKS). */
  guideAsks: string[];
  /**
   * When the access token expires, as the user entered it (epoch ms), for when Canvas doesn't say.
   * Cleared when the token is replaced.
   */
  tokenExpiresAt: number | null;
  /** After each sync, have the AI link files to to-do items the rules couldn't. */
  aiLinkFiles: boolean;
  /** Course websites the to-do list reads deadlines from (added and removed through /api/websites). */
  webSources: WebSource[];
  /** After each sync, have the AI read websites without a calendar feed when their pages changed. */
  aiReadPages: boolean;
  /**
   * The user's instructions for the AI, by course id ("also make a task for each reading with a date in
   * its title"). After a sync, the AI follows them for that course: it adds to-do items, or hides or shows
   * ones the rules decided on. Courses without instructions are left as the rules make them.
   */
  courseInstructions: Record<string, string>;
}

/** A to-do item the AI made by following the user's instructions for a course. */
export interface InstructedTask {
  /** Stable across runs: kept from the last run when it's the same item (same day, similar title). */
  uid: string;
  title: string;
  kind: TodoKind;
  due: number;
  allDay: boolean;
  /** The words in the course material its date comes from, and where they are ("Module: Unit 3"). */
  quote: string;
  where: string;
  /** The course document it's about (a reading's file), if any. */
  docId?: string;
  url?: string | null;
  /** When the AI first listed it: one already past by then is hidden, not shown as overdue. */
  addedAt: number;
}

/** What following a course's instructions came to (data/state/course-instructions.json, by course id). */
export interface InstructedState {
  /** A hash of the instructions and the course material last worked from (unchanged: nothing to do). */
  hash: string | null;
  ranAt: number | null;
  error: string | null;
  tasks: InstructedTask[];
  /** Items the rules listed that the instructions take off the list, and ones the rules hid that they put on it, with why. */
  hide: Record<string, string>;
  show: Record<string, string>;
  /** What the instructions ask that the AI can't do by adding, hiding or showing items, in its words. */
  unable?: string[];
  /** How checking the AI's changes went. */
  check?: CheckRecord;
}

/** A course's instructions and how following them went, for Settings. */
export interface InstructedInfo {
  courseId: number;
  ranAt: number | null;
  error: string | null;
  added: number;
  hidden: number;
  shown: number;
  unable: string[];
  /** How checking the changes went, when it didn't end with a check that changed nothing (see checkNote). */
  checkNote: string | null;
  /** The instructions or the course changed since the AI last followed them. */
  pending: boolean;
}

/** A course website the to-do list reads deadlines from. */
export interface WebSource {
  id: string;
  /** The address the user entered. */
  url: string;
  /** The Canvas course its items belong to; null: a course of its own, called `courseName`. */
  courseId: number | null;
  courseName: string;
  addedAt: number;
}

/** A deadline read from a website: from its calendar feed, or by the AI from its pages. */
export interface WebItem {
  /** Stable across updates: the feed's UID, or (for the AI's) kept from the last read when it's the same deadline. */
  uid: string;
  title: string;
  kind: TodoKind;
  due: number | null;
  end?: number | null;
  allDay: boolean;
  url: string | null;
  location?: string | null;
  description?: string;
  /** Why the rules leave it off the list (a release date, a late cutoff, a note…). */
  hidden: string | null;
  /** For the AI's: the text on the page it came from, and the page. */
  quote?: string;
  page?: string;
}

/** What was last read from a website. */
export interface WebState {
  /** feed: an iCalendar feed, read exactly; page: pages without one, read by the AI. */
  kind: "feed" | "page" | null;
  feedUrl: string | null;
  /** The pages read (page mode). */
  pages: string[];
  /** The site's or feed's name. */
  title: string | null;
  checkedAt: number | null;
  error: string | null;
  /** Page mode: a hash of the pages' text now, and of the text the AI last read (equal: nothing new to read). */
  pageHash: string | null;
  readHash: string | null;
  items: WebItem[];
  /** Page mode: how checking the AI's last reading went. */
  check?: CheckRecord;
}

/** A website with what was read from it, for Settings. */
export interface WebsiteInfo {
  source: WebSource;
  state: WebState;
  /** Items on the to-do list now (not hidden by the rules). */
  deadlines: number;
  /** Page mode: the pages changed since the AI last read them. */
  unread: boolean;
}

export interface PublicSettings extends Omit<Settings, "canvasToken" | "apiKey"> {
  apiKeySet: boolean;
  /** The key's last characters. */
  apiKeyHint: string;
  apiKeyFromEnv: boolean;
  /** Anthropic refused the key the last time it was used. */
  apiKeyRefused: boolean;
  tokenSet: boolean;
  tokenHint: string;
  /** The sync folder in use (syncDir, or the default). */
  syncDirResolved: string;
}

/** What's known about the Canvas access token's lifetime. */
export interface TokenStatus {
  /** When it expires (epoch ms); null when it doesn't, or when that isn't known. */
  expiresAt: number | null;
  /** Where the date comes from: Canvas, the user (in Settings), or nowhere (unknown). */
  source: "canvas" | "user" | null;
  /** When Canvas last refused the token (expired early, or deleted); null if it hasn't. */
  rejectedAt: number | null;
  checkedAt: number | null;
}

export interface AppStatus {
  settings: PublicSettings;
  models: ModelChoice[];
  lastSync: SyncReport | null;
  jobs: JobInfo[];
  /** Null when no token is set. */
  token: TokenStatus | null;
}

/** A course in the Settings list of courses to sync. */
export interface CourseChoice {
  id: number;
  name: string;
  code: string;
  term: string | null;
  /** In the current term (synced by default). */
  current: boolean;
  selected: boolean;
}

// ---------------------------------------------------------------------------- library

export type DocType = "pdf" | "image" | "html" | "text" | "office" | "video" | "audio" | "other";

/** A document in the library: a synced file, a course page, or a study guide. */
export interface Doc {
  /** "f<file id>", "p<course id>:<page url>". */
  id: string;
  courseId: number;
  kind: "file" | "page";
  name: string;
  /** Where it is in the sync folder, with forward slashes; null when not downloaded. */
  path: string | null;
  /** Where it goes in the sync folder, downloaded or not (for showing it in the folder tree). */
  location: string | null;
  type: DocType;
  size: number;
  createdAt: number | null;
  updatedAt: number | null;
  canvasUrl: string | null;
  /** Where it appears on Canvas: "Files: Lectures", "Module: Week 3", "Assignment: Problem Set 2". */
  places: string[];
  /** Other names for it: the titles modules give it (often more telling than the file name). */
  titles: string[];
  /** What kind of material it is (lecture, problem set, solutions, exam review…). */
  docKind: DocKind;
  /** Where it belongs on Canvas, for grouping: its first module, folder or page. */
  group: string;
  /** The group's position in the course (modules in Canvas's order first). */
  groupOrder: number;
  /** Why it isn't downloaded. */
  skipped?: string;
}

export interface ModuleItemView {
  title: string;
  type: string;
  indent: number;
  docId?: string;
  url?: string;
}

export interface ModuleView {
  id: number;
  name: string;
  items: ModuleItemView[];
}

export interface LinkView {
  title: string;
  url: string;
  place: string;
}

export interface LibraryCourse {
  id: number;
  name: string;
  code: string;
  /** Index into the course colors. */
  color: number;
  syncedAt: number | null;
  canvasUrl: string | null;
  docs: Doc[];
  modules: ModuleView[];
  links: LinkView[];
}

export interface Library {
  syncDir: string;
  courses: LibraryCourse[];
  guides: GuideInfo[];
}

// ---------------------------------------------------------------------------- sync

export interface SyncCourseReport {
  id: number;
  name: string;
  files: number;
  added: string[];
  updated: string[];
  skipped: Array<{ name: string; reason: string }>;
  errors: string[];
}

export interface SyncReport {
  startedAt: number;
  finishedAt: number;
  ok: boolean;
  cancelled?: boolean;
  courses: SyncCourseReport[];
  error?: string;
}

// ---------------------------------------------------------------------------- to-do

export type TodoKind = "assignment" | "quiz" | "exam" | "event";

/** How the work is handed in: on Canvas, through an external tool (Gradescope…), on paper, or not at all. */
export type SubmitMethod = "canvas" | "external" | "paper" | "none";

export interface TodoItem {
  /** "a<assignment id>", "e<event id>", "x<exam proposal id>", "c<custom id>", "w<website id>-<item>", "i<course id>-<item>". */
  id: string;
  courseId: number | null;
  title: string;
  kind: TodoKind;
  /** Due date, or the start of an event (epoch ms); null when there is none. */
  due: number | null;
  end?: number | null;
  allDay?: boolean;
  location?: string | null;
  url?: string | null;
  points?: number | null;
  method: SubmitMethod;
  /** For external tools: the tool's name ("Gradescope"). */
  tool?: string;
  /** What Canvas says about the submission (assignments only). */
  canvas: {
    submittedAt: number | null;
    state: string | null;
    excused: boolean;
    missing: boolean;
    late: boolean;
    graded: boolean;
    score: number | null;
  } | null;
  /** Done: Canvas has a record of the submission, or the user ticked it. */
  done: { by: "canvas" | "user"; at: number | null; detail: string } | null;
  /** Filtered out: by the rules (lectures, readings…) or by the user. */
  hidden: { by: "rule" | "user"; reason: string } | null;
  /** "instructions": made by the AI following the user's instructions for the course. */
  source: "assignment" | "event" | "exam-ai" | "custom" | "web" | "instructions";
  /** For items of a course that isn't a Canvas course, only a website's (from it, or added for it): that course's name ("1.234"). */
  courseLabel?: string;
  /** For items from a website: the site, and how they were read (its calendar feed, or the AI). */
  web?: { site: string; by: "feed" | "ai" };
  descriptionText?: string;
  /** Course files that go with it: linked in its description, found by name and module, or linked by the user. */
  files?: FileLink[];
  /** Other websites its description links to (an online problem set on another site). */
  links?: WebLink[];
  /** For exam dates the AI found: where it found them. */
  found?: { where: string; quote: string };
  /** On the list though the rules hid it, because the user's instructions for the course say so: why. */
  shownBecause?: string;
  /** The user changed these fields; the values are what they were before (Canvas's, or as added). */
  edited?: Partial<ItemFields>;
}

/** The fields of a to-do item the user can change. */
export interface ItemFields {
  title: string;
  kind: TodoKind;
  due: number | null;
  allDay: boolean;
}

/** What the user changed about an item. */
export interface TodoOverride {
  hidden?: boolean;
  done?: boolean;
  doneAt?: number;
  /** Documents the user linked to it. */
  addFiles?: string[];
  /** Linked documents the user removed. */
  removeFiles?: string[];
  /** The user's own title, label or date (instead of Canvas's). */
  edit?: Partial<ItemFields>;
}

/** An item the user added by hand. */
export interface CustomItem {
  id: string;
  courseId: number | null;
  /** With no courseId: the course that only comes from a website it's for ("1.234"), if any. */
  courseLabel?: string;
  title: string;
  kind: TodoKind;
  /** null: no due date. */
  due: number | null;
  allDay: boolean;
}

/** An exam date the AI found in a syllabus, calendar or announcement, waiting for the user to accept it. */
export interface ExamProposal {
  id: string;
  courseId: number;
  title: string;
  start: number;
  end: number | null;
  allDay: boolean;
  location: string | null;
  where: string;
  quote: string;
  status: "proposed" | "accepted" | "dismissed";
  foundAt: number;
}

export interface TodoData {
  items: TodoItem[];
  proposals: ExamProposal[];
  /** When the AI last looked for exam dates. */
  examsCheckedAt: number | null;
  /** Open items without files that the AI hasn't looked at since their course's files changed. */
  linksPending: number;
  /** How checking the AI's last exam dates and file links went, when it didn't end with a check that changed nothing (see checkNote). */
  examsCheckNote: string | null;
  linksCheckNote: string | null;
}

/** Files the AI linked to to-do items, and which items it has looked at. */
export interface AiLinkState {
  links: Record<string, Array<{ docId: string; role: "file" | "solutions"; why: string }>>;
  /** Item id → what the AI saw (a hash of the item and its course's files); unchanged: no need to look again. */
  considered: Record<string, string>;
  checkedAt: number | null;
  /** How checking the last run's links went. */
  check?: CheckRecord;
}

// ---------------------------------------------------------------------------- study guides

export interface GuideInfo {
  id: string;
  title: string;
  createdAt: number;
  courseIds: number[];
  docs: Array<{ id: string; name: string }>;
  /** "paused": stopped partway by the student, or by the app closing; it goes on from `progress`. */
  state: "running" | "paused" | "done" | "failed" | "cancelled";
  jobId?: string;
  error?: string;
  stats?: AgentStats;
  model: string;
  /** Kept whole, but out of the library's main list of guides. Only a done guide is archived; it stays archived while it's checked again. */
  archived?: boolean;
}

export interface Guide extends GuideInfo {
  instructions: string;
  markdown: string;
  /** Written and being proofread: `markdown` is the guide as written, shown until proofreading ends. */
  draft?: boolean;
  /** The AI's proofreading of the guide against its sources (guides from before it have none). */
  review?: GuideReview;
  /** How long each stage took, in order (guides from before it have none). */
  stages?: GuideStage[];
  /** Until it's done: what's finished, to go on from after a pause or a failure. */
  progress?: GuideProgress;
  /** The last time the done guide was checked again against its sources. */
  recheck?: GuideRecheck;
}

/**
 * Checking a done guide again: the same proofreading passes as when it was written, with figures of
 * their own. Under way (running or paused) until it has a review.
 */
export interface GuideRecheck {
  at: number;
  review?: GuideReview;
  stats?: AgentStats;
  stages?: GuideStage[];
  /** The guide's documents that couldn't be read, so weren't checked against, each with why. */
  unread?: string[];
}

/**
 * What a guide being written has finished. The guide as written is its `markdown` (with `draft`);
 * proofreading's edits are made to it as they come.
 */
export interface GuideProgress {
  /** Notes taken so far, by the heading of the batch they cover, of `batches`. */
  notes: Array<{ heading: string; text: string }>;
  batches?: number;
  /** The guide while it's written: its outline, and the sections written so far. */
  writing?: GuideWriting;
  /** Proofreading passes finished. */
  passes?: GuideReviewPass[];
  /** The pass under way: its edits so far, not yet checked, and what it fixed once its proofread finished. */
  open?: { changes: Array<{ find: string; replace: string }>; fixes?: string[] };
}

/** A guide outlined, then written a section at a time, so a pause loses at most the section under way. */
export interface GuideWriting {
  title: string;
  /** The paragraph under the title. */
  overview: string;
  /** Its main (##) sections, in order. */
  outline: Array<{ heading: string; covers: string }>;
  /** What's written so far, in the order written: each starts with a ## heading, and may hold more than one section. */
  parts: string[];
}

/** One stage of writing a guide: taking notes, writing, or a proofreading pass's proofread or check. */
export interface GuideStage {
  step: "notes" | "write" | "proofread" | "check";
  /** The proofreading pass, for "proofread" and "check". */
  pass?: number;
  /** Its conversations: one per batch of notes (four run at a time), otherwise one. */
  conversations: number;
  /** From its start to its end. */
  ms: number;
  /** Its conversations' times added up, and how much of that went to writing out what they submit (notes, the guide, edits). */
  busyMs: number;
  writingMs: number;
  outputTokens: number;
  /** Stopped partway: paused, failed or cancelled. */
  cut?: boolean;
}

/** Proofreading passes, repeated until one finds nothing to fix (or the passes run out). */
export interface GuideReview {
  passes: GuideReviewPass[];
  /** The last pass allowed still found things to fix. */
  capped?: boolean;
  /** Why proofreading stopped early, if it did. */
  stopped?: string;
}

export interface GuideReviewPass {
  /** What the proofreader fixed, in its words. */
  fixes: string[];
  /** How many edits it made; none means the guide came through this pass clean. */
  edits: number;
  /** The check of those edits against the sources: what it put back or corrected (none when every edit was right). */
  checked?: { corrections: string[] };
}

/** Ready-made instructions for study guides, ticked in the dialog. */
export const GUIDE_ASKS: Array<{ id: string; label: string; text: string }> = [
  { id: "diagrams", label: "Diagrams wherever they help", text: "Use visual diagrams wherever they would help understanding: flowcharts, concept maps, timelines, and drawn figures." },
  { id: "intuition", label: "Intuitive explanations", text: "Emphasize intuition: before formal statements, explain in plain words why things are true and what they mean." },
  { id: "examples", label: "Worked examples", text: "Include worked examples that show each method step by step." },
  { id: "practice", label: "Practice problems with answers", text: "End each section with a few practice problems, with answers in a collapsible <details> block." },
  { id: "concise", label: "Concise", text: "Keep it concise: a summary to review from, not a textbook." },
];
