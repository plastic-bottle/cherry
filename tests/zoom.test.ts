// Zooming document views: the − and + steps, and Ctrl+scroll.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stepZoom, wheelZoom } from "../core/client/zoomSteps.ts";

test("zoom steps go the way asked, through the table and past its ends", () => {
  // Through the table, from on a step and from between steps.
  assert.deepEqual([stepZoom(1, 1), stepZoom(1, -1), stepZoom(1.2, 1), stepZoom(1.2, -1)], [1.1, 0.9, 1.25, 1.1]);
  // A large image fitted at 7%: + and − change it by half again or a third less, never jump to the table's 50%.
  const fit = 0.066;
  assert.ok(stepZoom(fit, 1) > fit && stepZoom(fit, 1) < 0.5);
  assert.ok(stepZoom(fit, -1) < fit);
  // At the top and bottom, they stop.
  assert.equal(stepZoom(4, 1), 4);
  assert.equal(stepZoom(0.03, -1), 0.03);
});

test("Ctrl+scroll zooms in for scrolling up and out for scrolling down, in steps that add up", () => {
  const z = wheelZoom(1, -100);
  assert.ok(z > 1.15 && z < 1.3, `a mouse wheel notch is about a step (${z})`);
  assert.ok(Math.abs(wheelZoom(wheelZoom(1, -100), 100) - 1) < 1e-9, "in and out again comes back");
  assert.equal(wheelZoom(1, -3, 1), wheelZoom(1, -99), "lines count as about 33 pixels");
  assert.equal(wheelZoom(4, -1000), 4);
});
