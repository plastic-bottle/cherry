import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ID = "course-desk";
export const APP_NAME = "Cherry";
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.COURSE_DESK_DATA_DIR ? path.resolve(process.env.COURSE_DESK_DATA_DIR) : path.join(ROOT_DIR, "data");
export const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
/** What the sync knows about each course, the to-do list's changes, and the last sync's report. */
export const STATE_DIR = path.join(DATA_DIR, "state");
export const COURSES_DIR = path.join(STATE_DIR, "courses");
/** What was read from each course website: <id>.json, and <id>.pages.json for pages the AI reads. */
export const WEBSITES_DIR = path.join(STATE_DIR, "websites");
/** What following the user's instructions for each course came to (server/ai/instructions.ts). */
export const INSTRUCTED_FILE = path.join(STATE_DIR, "course-instructions.json");
export const GUIDES_DIR = path.join(DATA_DIR, "guides");
/** Claude Code's working folders, and documents converted to text for the AI. */
export const SCRATCH_DIR = path.join(DATA_DIR, "scratch");
export const DEFAULT_SYNC_DIR = path.join(DATA_DIR, "files");
export const CLIENT_DIST_DIR = path.join(ROOT_DIR, "dist", "client");
