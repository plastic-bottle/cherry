import path from "node:path";
import type { Effort, ModelChoice } from "../core/shared/types.ts";
import { keyRefused } from "../core/server/claudeCode.ts";
import { BadRequestError } from "../core/server/http.ts";
import { readJson, writeJson } from "../core/server/jsonStore.ts";
import { GUIDE_ASKS, type PublicSettings, type Settings, type WebSource } from "../shared/types.ts";
import { DEFAULT_SYNC_DIR, SETTINGS_FILE } from "./paths.ts";

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export const MODEL_CHOICES: ModelChoice[] = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (recommended)" },
  { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1 (most capable, about 2.5× the cost)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (faster, cheaper)" },
];

function defaults(): Settings {
  return {
    canvasUrl: "",
    canvasToken: "",
    courseIds: null,
    apiKey: "",
    syncDir: "",
    skipVideos: true,
    maxFileMb: 250,
    model: "claude-opus-5-5",
    effort: "high",
    guideNote: "",
    guideAsks: ["diagrams", "intuition"],
    tokenExpiresAt: null,
    aiLinkFiles: false,
    webSources: [],
    aiReadPages: false,
    courseInstructions: {},
  };
}

let cached: Settings | null = null;

export function getSettings(): Settings {
  cached ??= { ...defaults(), ...readJson<Partial<Settings>>(SETTINGS_FILE, {}) };
  return cached;
}

function save(s: Settings) {
  writeJson(SETTINGS_FILE, s);
  cached = s;
}

/** The course websites to read deadlines from (server/web/websites.ts adds and removes them). */
export function setWebSources(list: WebSource[]) {
  save({ ...getSettings(), webSources: list });
}

/** "canvas.school.edu", "https://canvas.school.edu/courses/123" → "https://canvas.school.edu". */
export function normalizeCanvasUrl(raw: string): string {
  let s = raw.trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}`;
  } catch {
    return s.replace(/\/+$/, "");
  }
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const next: Settings = { ...getSettings() };
  if (typeof patch.canvasUrl === "string") next.canvasUrl = normalizeCanvasUrl(patch.canvasUrl);
  if (typeof patch.canvasToken === "string" && patch.canvasToken.trim() !== next.canvasToken) {
    next.canvasToken = patch.canvasToken.trim();
    // A date entered for the old token doesn't apply to the new one.
    next.tokenExpiresAt = null;
  }
  if (patch.tokenExpiresAt === null || (typeof patch.tokenExpiresAt === "number" && Number.isFinite(patch.tokenExpiresAt))) next.tokenExpiresAt = patch.tokenExpiresAt;
  if (patch.courseIds === null || (Array.isArray(patch.courseIds) && patch.courseIds.every((x) => Number.isInteger(x)))) next.courseIds = patch.courseIds;
  if (typeof patch.apiKey === "string") next.apiKey = patch.apiKey.trim();
  if (typeof patch.syncDir === "string") next.syncDir = patch.syncDir.trim();
  if (typeof patch.skipVideos === "boolean") next.skipVideos = patch.skipVideos;
  if (typeof patch.maxFileMb === "number" && Number.isFinite(patch.maxFileMb)) next.maxFileMb = Math.max(1, Math.min(10_000, Math.round(patch.maxFileMb)));
  if (typeof patch.model === "string" && patch.model.trim()) next.model = patch.model.trim();
  if (patch.effort && EFFORTS.includes(patch.effort)) next.effort = patch.effort;
  if (typeof patch.guideNote === "string") next.guideNote = patch.guideNote.slice(0, 4000);
  if (typeof patch.aiLinkFiles === "boolean") next.aiLinkFiles = patch.aiLinkFiles;
  if (typeof patch.aiReadPages === "boolean") next.aiReadPages = patch.aiReadPages;
  // The whole set of instructions, by course id; a course with none (or only spaces) is left out.
  if (patch.courseInstructions && typeof patch.courseInstructions === "object" && !Array.isArray(patch.courseInstructions)) {
    const out: Record<string, string> = {};
    for (const [id, text] of Object.entries(patch.courseInstructions)) {
      if (/^\d+$/.test(id) && typeof text === "string" && text.trim()) out[id] = text.trim().slice(0, 2000);
    }
    next.courseInstructions = out;
  }
  if (Array.isArray(patch.guideAsks)) next.guideAsks = patch.guideAsks.filter((a) => GUIDE_ASKS.some((g) => g.id === a));
  save(next);
  return next;
}

export function syncDir(s: Settings = getSettings()): string {
  return s.syncDir ? path.resolve(s.syncDir) : DEFAULT_SYNC_DIR;
}

/** The key AI runs use: the one in Settings, or the environment's. */
export const anthropicKey = (s: Settings = getSettings()): string => s.apiKey || (process.env.ANTHROPIC_API_KEY ?? "").trim();

/** Whether runs that start on their own (after a sync) can: there's a key, and Anthropic hasn't refused it. */
export const aiReady = (): boolean => anthropicKey() !== "" && !keyRefused(anthropicKey());

/** Before an AI run the user asks for: a missing key is said right away, not in a failed run. */
export function requireKey(): void {
  if (!anthropicKey()) throw new BadRequestError("The AI needs an Anthropic API key. Add yours in Settings.");
}

export function publicSettings(s: Settings = getSettings()): PublicSettings {
  const { canvasToken, apiKey, ...rest } = s;
  const key = anthropicKey(s);
  return {
    ...rest,
    tokenSet: canvasToken.length > 0,
    tokenHint: canvasToken ? `…${canvasToken.slice(-4)}` : "",
    apiKeySet: key !== "",
    apiKeyHint: key ? `…${key.slice(-4)}` : "",
    apiKeyFromEnv: !apiKey && key !== "",
    apiKeyRefused: keyRefused(key),
    syncDirResolved: syncDir(s),
  };
}
