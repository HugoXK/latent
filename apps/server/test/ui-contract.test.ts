import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { outcomeActions } from "../public/lib/outcomes.js";

/**
 * #203 AC5: the idea card shows its status and offers only the outcomes that
 * are legal from it. The visibility rule is asked directly, not matched against
 * the page source; the asset assertions only pin the wiring a browser needs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "../public/index.html"), "utf8");
const script = readFileSync(join(here, "../public/app.js"), "utf8");

test("a killed idea offers nothing, and a parked idea offers only revive", () => {
  assert.deepEqual(outcomeActions("killed"), { park: false, kill: false, revive: false });
  assert.deepEqual(outcomeActions("parked"), { park: false, kill: false, revive: true });
  for (const status of ["developed", "incubating", "verifying", "viable"]) {
    assert.deepEqual(outcomeActions(status), { park: true, kill: true, revive: false }, status);
  }
});

test("each outcome button has an aria-label and a stable id", () => {
  for (const [id, label] of [
    ["park-idea", "Park this idea"],
    ["kill-idea", "Kill this idea"],
    ["revive-idea", "Revive this idea"],
  ]) {
    const button = new RegExp(`<button[^>]*id="${id}"[^>]*aria-label="${label}"`);
    assert.match(html, button);
  }
  assert.match(html, /id="idea-status"/);
});

test("the card applies the rule and posts to the park, kill and revive routes as a human", () => {
  assert.match(script, /import \{ outcomeActions \} from "\.\/lib\/outcomes\.js"/);
  assert.match(script, /park\.hidden = !actions\.park/);
  assert.match(script, /revive\.hidden = !actions\.revive/);
  assert.match(script, /const UI_PRINCIPAL = \{ id: "ui", kind: "human" \}/);
  assert.match(script, /await api\(`\/v1\/ideas\/\$\{id\}\/\$\{kind\}`, \{/);
});
