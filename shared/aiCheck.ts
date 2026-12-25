// What checking an AI's result came to: each check is a fresh conversation that corrects the result,
// repeated until one changes nothing, at most a few times (server/ai/checkLoop.ts).

export interface CheckRecord {
  /** What each check changed, in its words; an empty one changed nothing. */
  passes: Array<{ changes: string[] }>;
  /** The last check allowed still changed things. */
  capped?: boolean;
  /** Why checking stopped early, if it did. */
  stopped?: string;
}

/**
 * When the result wasn't confirmed by a check that changed nothing: how checking went, to follow
 * "Checking these …" ("was still finding mistakes after 3 passes"). Null when it was.
 */
export function checkNote(c: CheckRecord | null | undefined): string | null {
  if (!c) return null;
  if (c.stopped) return `didn't finish (${c.stopped})`;
  if (c.capped) return `was still finding mistakes after ${c.passes.length} passes`;
  return null;
}
