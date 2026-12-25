// Checking an AI's result before it reaches the student: a fresh conversation gets the same task and
// material, and the result, and submits it corrected; this repeats until a check changes nothing, at
// most MAX_CHECKS times. Whether a check changed anything is decided by comparing results, not by what
// the AI says.
import { z } from "zod";
import type { CheckRecord } from "../../shared/aiCheck.ts";

export const MAX_CHECKS = 3;

/** The field a checker's submit tool adds: what it changed. */
export const changesField = z.array(z.string()).describe("What you changed, one short line each; empty if everything was right");
export const changeLines = (x: unknown) =>
  ((x as string[] | undefined) ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);

/** The nudge for a checker that stopped without submitting. */
export const checkerNudge = (submitTool: string) => `Please finish by calling ${submitTool} with the whole result, corrected, and what you changed.`;

/** The checker's system prompt, around the task the result was made for. */
export function checkerSystem(task: string, submitTool: string): string {
  return `You check another assistant's work before it reaches a university student. It was given the task below and the same material you're given, and its result is shown after the material.

Check every entry of the result against the material and the task. Fix entries that are wrong, remove ones that don't belong, and add any the task calls for that it missed; leave right entries exactly as they are. Then submit the whole result, corrected, with ${submitTool}, and list what you changed in \`changes\`, one short line each (empty if everything was right).

<task>
${task}
</task>`;
}

/** The checker's opening: the producer's opening, then the result, and what earlier checks changed. */
export function checkerOpening(opening: string, result: unknown, earlier: string[]): string {
  return [
    opening,
    `## The result to check\n\n${JSON.stringify(result, null, 2)}`,
    earlier.length ? `Earlier checks already made these changes; leave them unless the material clearly shows one is wrong:\n${earlier.map((e) => `- ${e}`).join("\n")}` : "",
    "Check the result above.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Checks `first` until a check leaves it the same (by `same`), at most MAX_CHECKS times. A check that
 * fails ends the checking with the result as it stands; cancelling cancels.
 */
export async function checkUntilClean<T>(
  first: T,
  checkOnce: (current: T, pass: number, earlier: string[]) => Promise<{ result: T; changes: string[] }>,
  same: (a: T, b: T) => boolean,
  signal: AbortSignal,
): Promise<{ result: T; check: CheckRecord }> {
  let current = first;
  const check: CheckRecord = { passes: [] };
  try {
    for (let n = 1; n <= MAX_CHECKS; n++) {
      const out = await checkOnce(
        current,
        n,
        check.passes.flatMap((p) => p.changes),
      );
      const changed = !same(out.result, current);
      check.passes.push({ changes: changed ? (out.changes.length ? out.changes : ["(not described)"]) : [] });
      current = out.result;
      if (!changed) break;
      if (n === MAX_CHECKS) check.capped = true;
    }
  } catch (err) {
    if (signal.aborted) throw err;
    check.stopped = err instanceof Error ? err.message : String(err);
  }
  return { result: current, check };
}

/** Whether two lists hold the same entries, by `key`, in any order. */
export function sameEntries<T>(a: T[], b: T[], key: (x: T) => string): boolean {
  if (a.length !== b.length) return false;
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.every((k, i) => k === kb[i]);
}

/** Text compared loosely: case and spacing don't count. */
export const loose = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
