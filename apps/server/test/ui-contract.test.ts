import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * #203 AC5: the idea card shows its status and offers only the outcomes that
 * are legal from it. This is a contract test over the shipped assets — it does
 * not run a browser, it pins the wiring a browser needs.
 */

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, "../public/index.html"), "utf8");
const script = readFileSync(join(here, "../public/app.js"), "utf8");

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

test("the card renders the status and hides the buttons the status forbids", () => {
  assert.match(script, /\$\("#idea-status"\)\.textContent = idea\.status/);
  assert.match(script, /park\.hidden = parked \|\| killed/);
  assert.match(script, /revive\.hidden = !parked && !killed/);
});

test("the buttons post to the park, kill and revive routes as a human", () => {
  assert.match(script, /const UI_PRINCIPAL = \{ id: "ui", kind: "human" \}/);
  assert.match(script, /await api\(`\/v1\/ideas\/\$\{id\}\/\$\{kind\}`, \{/);
  assert.match(script, /reason, principal: UI_PRINCIPAL/);
});
