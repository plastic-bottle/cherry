// Runs an AI agent through Claude Code (the Claude Agent SDK) with the user's Anthropic API key,
// billed per token. Generalized from Iris: the app gives the system prompt, the opening message
// and its tools (an in-process MCP server); the run ends when one of the tools reports that the
// AI's submission was accepted.
//
// Built-in Claude Code tools are off, except Read when `readRoots` is given: then the AI can read
// files (PDFs page by page, images, text) inside those folders and nowhere else.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  createSdkMcpServer,
  query,
  tool,
  type HookCallback,
  type Query,
  type SDKAssistantMessageError,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { z } from "zod";
import { estimateCost } from "../shared/pricing.ts";
import { emptyStats, type AgentStats, type Effort } from "../shared/types.ts";
import { isInside } from "./jsonStore.ts";

/** An image sent with the opening message, base64-encoded. */
export interface OpeningImage {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
}

/** The opening message: text, or text with images (shown to the model before it). */
export type Opening = string | { text: string; images: OpeningImage[] };

export interface AgentTool {
  name: string;
  description: string;
  /** Validates the input (and describes it to the model). */
  input: z.ZodObject<z.ZodRawShape>;
  /** Runs a call; `args` has been validated against `input`. */
  run: (args: Record<string, unknown>) => Promise<{ content: string; isError?: boolean }>;
}

export interface AgentHooks {
  status: (message: string) => void;
  note: (text: string) => void;
  stats: (stats: AgentStats) => void;
}

export interface AgentRun {
  /** Identifies the app in Claude Code's requests. */
  appId: string;
  /** The Anthropic API key the run is billed to. */
  apiKey: string;
  /** Claude Code's working folder (kept apart from the user's files). */
  workDir: string;
  /** Claude Code's own settings folder, for this app alone: the user's Claude Code, and its sign-in, is never used. */
  configDir: string;
  model: string;
  effort: Effort;
  system: string;
  opening: Opening;
  /** Name of the in-process MCP server that carries `tools`. */
  mcpServer: string;
  tools: AgentTool[];
  /** Folders the AI may read files in with Claude Code's Read tool. None: no Read tool. */
  readRoots?: string[];
  /** Upper bound on model turns, so a confused run can't go on forever. */
  maxTurns: number;
  /** Sent when the AI ends its turn without submitting. */
  nudge: string;
  /** Whether the AI's submission has been accepted (by one of `tools`): the run is complete. */
  finished: () => boolean;
  /** Status while the AI writes the input of a tool call, given the lines written so far. */
  writingStatus?: (toolName: string, lines: number) => string | null;
  hooks: AgentHooks;
  signal: AbortSignal;
}

export class AgentStopped extends Error {
  constructor(
    message: string,
    readonly cancelled = false,
  ) {
    super(message);
  }
}

/**
 * The environment for the Claude Code process: it can only use the API key given. Any other way of
 * reaching Claude is removed, and so is a Claude account sign-in (which it keeps in its settings folder).
 */
export function apiKeyEnv(run: Pick<AgentRun, "appId" | "apiKey" | "configDir">): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: run.appId };
  env[pathKey(env)] = currentPath();
  for (const key of [
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  ]) {
    delete env[key];
  }
  env.ANTHROPIC_API_KEY = run.apiKey;
  env.CLAUDE_CONFIG_DIR = run.configDir;
  return env;
}

const baseOptions = (run: AgentRun) => {
  fs.mkdirSync(run.workDir, { recursive: true });
  fs.mkdirSync(run.configDir, { recursive: true });
  return {
    cwd: run.workDir,
    env: apiKeyEnv(run),
    // Don't load any Claude Code settings, CLAUDE.md files, plugins or MCP servers.
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    tools: [] as string[],
  };
};

/** A user-message channel: the session stays open, so the app can send follow-ups. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  send(message: Opening) {
    const content: SDKUserMessage["message"]["content"] =
      typeof message === "string"
        ? message
        : [
            ...message.images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.data } })),
            { type: "text" as const, text: message.text },
          ];
    this.queue.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null });
    this.wake?.();
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

// ---------------------------------------------------------------------------- the key, and this computer

/** The key Anthropic last refused, so runs that start on their own don't try it again. */
let refusedKey: string | null = null;
export const keyRefused = (apiKey: string) => apiKey !== "" && apiKey === refusedKey;

/** The name the environment gives PATH (Windows writes "Path"). */
const pathKey = (env: Record<string, string | undefined>) => Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";

let pathNow: string | null = null;

/**
 * This process's PATH, and on Windows also the user's and the machine's as they are now (from the
 * registry): a program started before a tool was installed (Cerulean, then Cherry) still finds it.
 */
function currentPath(): string {
  if (pathNow !== null) return pathNow;
  const own = process.env[pathKey(process.env)] ?? "";
  if (process.platform !== "win32") return (pathNow = own);
  const fromRegistry = (key: string) => {
    const r = spawnSync("reg", ["query", key, "/v", "Path"], { encoding: "utf8", windowsHide: true });
    const m = /\bPath\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(r.stdout ?? "");
    return m ? m[1].trim().replace(/%([^%]+)%/g, (s, name: string) => process.env[name] ?? s) : "";
  };
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const dir of [own, fromRegistry("HKCU\\Environment"), fromRegistry("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")].join(";").split(";")) {
    const d = dir.trim();
    if (d && !seen.has(d.toLowerCase())) {
      seen.add(d.toLowerCase());
      dirs.push(d);
    }
  }
  return (pathNow = dirs.join(";"));
}

let rangesWork: boolean | null = null;

/**
 * Whether Claude Code can read a PDF in page ranges here: it draws the pages with Poppler's pdftoppm,
 * which Windows doesn't have unless it's installed. Without it, a PDF can only be read whole, which
 * Claude Code does for up to 10 pages.
 */
export function pdfPageRangesWork(): boolean {
  rangesWork ??=
    spawnSync(process.platform === "win32" ? "where" : "which", ["pdftoppm"], { windowsHide: true, stdio: "ignore", env: { ...process.env, [pathKey(process.env)]: currentPath() } })
      .status === 0;
  return rangesWork;
}

// ---------------------------------------------------------------------------- the run

/** Only lets Claude Code's Read tool open files inside `roots`. */
function readGuard(roots: string[]): HookCallback {
  return async (input) => {
    const toolInput = (input as { tool_input?: { file_path?: unknown } }).tool_input;
    const p = toolInput?.file_path;
    if (typeof p === "string" && roots.some((r) => isInside(r, p))) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: "deny" as const,
        permissionDecisionReason: "Only the documents listed in the task can be read.",
      },
    };
  };
}

/** Runs the agent until its submission is accepted. Returns the run's usage; throws AgentStopped otherwise. */
export async function runAgent(run: AgentRun): Promise<AgentStats> {
  const { signal, hooks } = run;
  if (!run.apiKey) throw new AgentStopped("The AI needs an Anthropic API key. Add yours in Settings.");
  const started = Date.now();
  const stats = emptyStats();
  const updateStats = (patch: Partial<AgentStats>) => {
    Object.assign(stats, patch, { durationMs: Date.now() - started });
    hooks.stats({ ...stats });
  };

  /** A response is still arriving; its token counts come at its end. */
  let responseOpen = false;
  const tools = run.tools.map((t) =>
    tool(t.name, t.description, t.input.shape, async (args: unknown) => {
      const parsed = t.input.safeParse(args);
      if (!parsed.success) return { content: [{ type: "text" as const, text: `Invalid input: ${parsed.error.message}` }], isError: true };
      const out = await t.run(parsed.data as Record<string, unknown>);
      if (run.finished()) {
        // An answer would have Claude Code send (and bill) another request, so it gets none.
        if (!responseOpen) end();
        return new Promise<never>(() => {});
      }
      return { content: [{ type: "text" as const, text: out.content }], ...(out.isError ? { isError: true } : {}) };
    }),
  );
  const server = createSdkMcpServer({ name: run.mcpServer, version: "1.0.0", tools, alwaysLoad: true });
  const reading = run.readRoots?.length ? run.readRoots : null;

  const inbox = new Inbox();
  let stderr = "";
  // Ends the run at once. Left to close by itself, Claude Code goes on for seconds, sending requests
  // that are billed; it has nothing to save.
  let child: ChildProcess | null = null;
  const end = () => {
    child?.kill();
    q.close();
  };
  signal.addEventListener("abort", end);
  const q: Query = query({
    prompt: inbox,
    options: {
      ...baseOptions(run),
      tools: reading ? ["Read"] : [],
      model: run.model,
      effort: run.effort,
      systemPrompt:
        run.system +
        `\n\nYour tools are provided by the "${run.mcpServer}" server, so their full names carry the prefix mcp__${run.mcpServer}__ (for example mcp__${run.mcpServer}__${run.tools[0].name}).` +
        (reading
          ? pdfPageRangesWork()
            ? " You can also open the files listed in the task with the Read tool (for a PDF longer than 10 pages, read it in ranges of up to 20 pages with the `pages` parameter)."
            : " You can also open the files listed in the task with the Read tool. Read each PDF whole, without the `pages` parameter: reading page ranges needs a PDF tool this computer doesn't have, so it always fails. If Read says a PDF is too long to read whole, it can't be read here: go on without it, and say which documents you couldn't read."
          : ""),
      mcpServers: { [run.mcpServer]: server },
      allowedTools: [`mcp__${run.mcpServer}__*`, ...(reading ? ["Read"] : [])],
      hooks: reading ? { PreToolUse: [{ matcher: "Read", hooks: [readGuard(reading)] }] } : undefined,
      permissionMode: "dontAsk",
      maxTurns: run.maxTurns,
      includePartialMessages: true,
      spawnClaudeCodeProcess: ({ command, args, cwd, env }) => {
        const p = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        p.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
        child = p;
        return p;
      },
    },
  });

  // Usage per API response. Assistant messages carry a snapshot taken while the response is still
  // streaming, so the final counts come from the message_start / message_delta stream events.
  type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_creation?: { ephemeral_1h_input_tokens?: number | null } | null };
  const usageById = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }>();
  let streamingId: string | null = null;
  const recordUsage = (id: string, u: Usage) => {
    const prev = usageById.get(id);
    usageById.set(id, {
      input: Math.max(prev?.input ?? 0, u.input_tokens ?? 0),
      output: Math.max(prev?.output ?? 0, u.output_tokens ?? 0),
      cacheRead: Math.max(prev?.cacheRead ?? 0, u.cache_read_input_tokens ?? 0),
      cacheWrite: Math.max(prev?.cacheWrite ?? 0, u.cache_creation_input_tokens ?? 0),
      cacheWrite1h: Math.max(prev?.cacheWrite1h ?? 0, u.cache_creation?.ephemeral_1h_input_tokens ?? 0),
    });
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let cacheWrite1h = 0;
    for (const v of usageById.values()) {
      input += v.input;
      output += v.output;
      cacheRead += v.cacheRead;
      cacheWrite += v.cacheWrite;
      cacheWrite1h += v.cacheWrite1h;
    }
    const tokens = { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite };
    updateStats({ apiCalls: usageById.size, ...tokens, costUsd: estimateCost(run.model, { ...tokens, cacheWrite1hTokens: cacheWrite1h }) });
  };

  let stop: string | null = null;
  let nudges = 0;
  let toolInput = { name: "", newlines: 0, lastStatus: 0 };
  // The app's tool call being written out, and since when.
  let writing: { index: number; since: number } | null = null;

  /** What an API error means for the run; null when the run may still go on. */
  const whyStopped = (e: SDKAssistantMessageError): string | null => {
    if (e === "authentication_failed") {
      refusedKey = run.apiKey;
      return "Anthropic refused your API key. Check it in Settings.";
    }
    if (e === "billing_error") return "Your Anthropic account is out of credits, or has a billing problem. Check it at platform.claude.com.";
    if (e === "model_not_found") return `The model ${run.model} isn't available with your API key. Choose another model in Settings.`;
    if (e === "rate_limit") return "Your Anthropic account's rate limit was reached. Try again in a few minutes.";
    return null;
  };

  const handle = (msg: SDKMessage) => {
    switch (msg.type) {
      case "assistant": {
        const m = msg.message;
        if (m.usage) recordUsage(m.id, m.usage);
        for (const block of m.content) {
          if (block.type === "text" && block.text.trim()) hooks.note(block.text.trim());
          else if (block.type === "thinking" && block.thinking.trim()) hooks.note(block.thinking.trim());
          else if (block.type === "tool_use" && block.name === "Read") {
            const input = block.input as { file_path?: string; pages?: string };
            if (input.file_path) hooks.status(`Reading ${path.basename(input.file_path)}${input.pages ? `, pages ${input.pages}` : ""}…`);
          }
        }
        if (msg.error) stop = whyStopped(msg.error) ?? stop;
        break;
      }
      case "stream_event": {
        const ev = msg.event;
        if (ev.type === "message_start") {
          streamingId = ev.message.id;
          writing = null;
          recordUsage(ev.message.id, ev.message.usage);
        } else if (ev.type === "message_delta" && streamingId) {
          recordUsage(streamingId, ev.usage);
        } else if (ev.type === "content_block_start" && ev.content_block.type === "tool_use") {
          toolInput = { name: ev.content_block.name, newlines: 0, lastStatus: 0 };
          if (ev.content_block.name.startsWith(`mcp__${run.mcpServer}__`)) writing = { index: ev.index, since: Date.now() };
        } else if (ev.type === "content_block_stop" && writing?.index === ev.index) {
          updateStats({ writingMs: (stats.writingMs ?? 0) + Date.now() - writing.since });
          writing = null;
        } else if (ev.type === "content_block_delta" && ev.delta.type === "input_json_delta" && run.writingStatus) {
          toolInput.newlines += ev.delta.partial_json.split("\\n").length - 1;
          const now = Date.now();
          if (now - toolInput.lastStatus > 1500) {
            const s = run.writingStatus(toolInput.name.replace(`mcp__${run.mcpServer}__`, ""), toolInput.newlines + 1);
            if (s) {
              toolInput.lastStatus = now;
              hooks.status(s);
            }
          }
        }
        break;
      }
      case "system": {
        if (msg.subtype === "init" && msg.apiKeySource !== "ANTHROPIC_API_KEY") {
          stop = `Claude Code isn't using your API key (it says ${msg.apiKeySource}), so the run was stopped.`;
        } else if (msg.subtype === "api_retry") {
          // Waiting helps with a rate limit or an overloaded API, not with a refused key.
          if (msg.error !== "rate_limit") stop = whyStopped(msg.error);
          if (!stop) hooks.status(`The API had a problem (${msg.error}); retrying (attempt ${msg.attempt} of ${msg.max_retries})…`);
        }
        break;
      }
      case "result": {
        const mu = Object.values(msg.modelUsage ?? {});
        if (mu.length) {
          updateStats({
            inputTokens: mu.reduce((s, u) => s + u.inputTokens, 0),
            outputTokens: mu.reduce((s, u) => s + u.outputTokens, 0),
            cacheReadTokens: mu.reduce((s, u) => s + u.cacheReadInputTokens, 0),
            cacheWriteTokens: mu.reduce((s, u) => s + u.cacheCreationInputTokens, 0),
          });
        }
        if (run.finished() || stop) break;
        if (msg.subtype !== "success") {
          stop =
            msg.subtype === "error_max_turns"
              ? "The AI used up its turn budget without finishing."
              : `Claude Code stopped: ${msg.errors?.join("; ") || msg.subtype}`;
        } else if (msg.is_error) {
          stop = `Claude Code reported an error: ${msg.result}`;
        } else if (nudges++ < 2) {
          inbox.send(run.nudge);
        } else {
          stop = "The AI stopped without finishing.";
        }
        break;
      }
    }
  };

  try {
    inbox.send(run.opening);
    hooks.status(`Sending the task to ${run.model}…`);
    for await (const msg of q) {
      handle(msg);
      if (msg.type === "result" || msg.type === "system") responseOpen = false;
      else if (msg.type === "stream_event" && msg.event.type === "message_start") responseOpen = true;
      else if (msg.type === "stream_event" && msg.event.type === "message_stop") responseOpen = false;
      if (stop || (run.finished() && !responseOpen)) {
        end(); // before leaving the loop, which waits for Claude Code to close
        break;
      }
    }
  } catch (err) {
    if (signal.aborted) throw new AgentStopped("Cancelled", true);
    const detail = err instanceof Error ? err.message : String(err);
    stop = `Claude Code failed: ${detail}${stderr.trim() ? ` (${stderr.trim().split("\n").pop()})` : ""}`;
  } finally {
    signal.removeEventListener("abort", end);
    inbox.close();
    end();
  }

  updateStats({});
  if (run.finished()) return { ...stats };
  if (signal.aborted) throw new AgentStopped("Cancelled", true);
  throw new AgentStopped(stop ?? "Claude Code ended the session unexpectedly.");
}
