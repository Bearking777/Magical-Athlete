import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { Engine, RACERS, PLAYER_NAMES, GOLD, SILVER, FINISH, WILD_SPECIALS, nm } from "./engine.mjs";

const htmlPath = fileURLToPath(new URL("../Magical Athlete — aligned to Figma mockups.html", import.meta.url));
const html = await readFile(htmlPath, "utf8");
const lobbyViewPath = fileURLToPath(new URL("./lobby-view.mjs", import.meta.url));
const lobbyView = await readFile(lobbyViewPath, "utf8");

test("browser entry imports the shared rules engine as a module", () => {
  assert.match(html, /<script type="module">/);
  assert.match(html, /from "\.\/multiplayer\/engine\.mjs"/);
  assert.doesNotMatch(html, /class Engine\s*\{/);
});

test("browser entry JavaScript parses after removing its static import", () => {
  const startTag = '<script type="module">';
  const start = html.indexOf(startTag);
  const end = html.indexOf("</script>", start + startTag.length);
  assert.ok(start >= 0 && end > start, "main module script boundaries should exist");
  const source = html.slice(start + startTag.length, end);
  const withoutImports = source.replace(/^import\s+\{[^}]+\}\s+from\s+["'][^"']+["'];\s*$/gm, "");
  assert.doesNotMatch(withoutImports, /^import\s/m);
  assert.doesNotThrow(() => new vm.Script(withoutImports));
});

test("shared engine exports every symbol imported by the browser entry", () => {
  assert.equal(typeof Engine, "function");
  assert.ok(RACERS.hare);
  assert.equal(PLAYER_NAMES.length, 4);
  assert.equal(GOLD.length, 4);
  assert.equal(SILVER.length, 4);
  assert.equal(FINISH, 30);
  assert.ok(WILD_SPECIALS[4]);
  assert.equal(nm("hare"), RACERS.hare.name);
});

test("multiplayer board consumes authoritative movement and effect events", () => {
  assert.match(html, /from "\.\/multiplayer\/pixi-move-planner\.mjs"/);
  assert.match(html, /planPixiMoves\(multiplayerLastRacers,model\.racers,state\.events\|\|\[\]\)/);
  assert.match(html, /animateMove\(move\.id,move\.from,move\.to,move\.warp\)/);
  assert.match(html, /renderMultiplayerEventEffects\(state\.events\|\|\[\],state\.eventSequence\|\|0\)/);
  assert.match(html, /event\.type==="star"/);
  assert.match(html, /event\.type==="eliminate"/);
  assert.match(html, /renderMultiplayerNarration\(state\)/);
  assert.match(html, /state\.narrationSequence/);
  assert.match(html, /state\.eventSequence/);
});

test("multiplayer turn prompts use readable labels but submit original choices", () => {
  assert.match(lobbyView, /formatPromptChoice\(activePrompt, choice\)/);
  assert.match(lobbyView, /controller\.respondToPrompt\(choice\)/);
  assert.match(lobbyView, /Your turn — roll the dice/);
});
