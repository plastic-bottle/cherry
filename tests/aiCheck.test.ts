// Checking an AI's result in fresh conversations until one changes nothing (server/ai/checkLoop.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUntilClean, sameEntries } from "../server/ai/checkLoop.ts";

test("an AI's result is checked until a check changes nothing, at most three times", async () => {
  const same = (a: number[], b: number[]) => sameEntries(a, b, String);
  // Each check returns the list scripted for it (or fails); the result starts as [1, 2].
  const run = (checks: Array<number[] | Error>, signal = new AbortController().signal) =>
    checkUntilClean(
      [1, 2],
      async (current, pass, earlier) => {
        const c = checks[pass - 1];
        if (c instanceof Error) throw c;
        return { result: c ?? current, changes: [`check ${pass} after ${earlier.length} earlier`] };
      },
      same,
      signal,
    );

  // The same entries in another order are no change, whatever the checker says it did.
  assert.deepEqual(await run([[2, 1]]), { result: [2, 1], check: { passes: [{ changes: [] }] } });

  // A fix, then a check that changes nothing; the second is told what the first changed.
  assert.deepEqual(await run([[1, 3], [3, 1]]), {
    result: [3, 1],
    check: { passes: [{ changes: ["check 1 after 0 earlier"] }, { changes: [] }] },
  });

  // Never settling: three checks, then it says the last still changed things.
  const capped = await run([[1], [2], [3], [4]]);
  assert.deepEqual(capped.result, [3]);
  assert.equal(capped.check.passes.length, 3);
  assert.equal(capped.check.capped, true);

  // A check that fails keeps the result as it stands, with why.
  const failed = await run([[5], new Error("usage limit")]);
  assert.deepEqual(failed.result, [5]);
  assert.equal(failed.check.stopped, "usage limit");

  // Cancelling cancels instead.
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(run([new Error("Cancelled")], ac.signal), /Cancelled/);
});
