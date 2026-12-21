import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { SeededRng } from "./seeded-rng.mjs";

const gamePath = fileURLToPath(new URL("../Magical Athlete — aligned to Figma mockups.html", import.meta.url));
const html = await readFile(gamePath, "utf8");
const engineStart = html.indexOf("const RACERS={");
const engineEnd = html.indexOf("/*ENGINE_END*/", engineStart);
if (engineStart < 0 || engineEnd < 0) {
  throw new Error("Could not locate the embedded game engine markers.");
}
const engineSource = html.slice(engineStart, engineEnd) +
  "\nglobalThis.__engineTest = { Engine, shuffle };";
const sandbox = {};
vm.runInNewContext(engineSource, sandbox);
const { Engine } = sandbox.__engineTest;

function makeHooks(random) {
  return {
    random,
    say() {},
    async event() {},
    async wait() {},
    async askPick(_player, candidates) { return candidates[0]; },
  };
}

async function draftWithSeed(seed) {
  const rng = new SeededRng(seed);
  const engine = new Engine(makeHooks(() => rng.next()));
  await engine.draft();
  return {
    teams: engine.teams,
    leftover: engine.leftover,
    revealOrder: engine.log.filter(line => line.startsWith("Draft ")),
  };
}

test("embedded engine accepts an injected random source", () => {
  let calls = 0;
  const engine = new Engine(makeHooks(() => { calls++; return 0.5; }));
  assert.equal(typeof engine.random, "function");
  assert.equal(calls, 0);
});

test("draft shuffle and bot draft picks are reproducible for the same seed", async () => {
  const first = await draftWithSeed("same-room-seed");
  const second = await draftWithSeed("same-room-seed");
  assert.deepEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(second)));
});

test("draft consumes the injected random source rather than requiring browser APIs", async () => {
  let calls = 0;
  const engine = new Engine(makeHooks(() => { calls++; return 0.25; }));
  await engine.draft();
  assert.ok(calls > 0, "expected draft shuffle and bot choices to consume injected RNG");
  assert.equal(engine.teams.length, 4);
  assert.equal(engine.teams.every(team => team.length === 4), true);
});

test("engine accepts a snapshot-capable SeededRng instance", () => {
  const rng = new SeededRng("engine-object-rng");
  const expected = new SeededRng("engine-object-rng").next();
  const engine = new Engine({ ...makeHooks(undefined), rng });
  assert.equal(engine.rng, rng);
  assert.equal(engine.random(), expected);
});

test("default controller keeps the original player-zero-only behavior", async () => {
  const pickedBy = [];
  const hooks = makeHooks(() => 0.5);
  hooks.askPick = async player => { pickedBy.push(player); return "hare"; };
  const engine = new Engine(hooks);
  await engine.draft();
  assert.equal(pickedBy.every(player => player === 0), true);
  assert.equal(pickedBy.length, 4);
});

test("draft requests picks from every seat configured as human", async () => {
  const pickedBy = [];
  const hooks = makeHooks(() => 0.5);
  hooks.isHumanPlayer = () => true;
  hooks.askPick = async (player, candidates) => {
    pickedBy.push(player);
    return candidates[0];
  };
  const engine = new Engine(hooks);
  await engine.draft();
  assert.equal(pickedBy.length, 16);
  assert.deepEqual([...new Set(pickedBy)].sort(), [0, 1, 2, 3]);
});

test("race selection requests choices from human seats and keeps bots automated", async () => {
  const pickedBy = [];
  const hooks = makeHooks(() => 0.5);
  hooks.isHumanPlayer = player => player === 2;
  hooks.askPick = async (player, candidates) => {
    pickedBy.push(player);
    return candidates[0];
  };
  const engine = new Engine(hooks);
  engine.teams = [
    ["hare", "coach", "alchemist", "baby"],
    ["rocket", "legs", "banana", "centaur"],
    ["gunk", "duelist", "flipflop", "scoocher"],
    ["romantic", "hypnotist", "mouth", "suckerfish"],
  ];
  await engine.pickRacers();
  assert.deepEqual(pickedBy, [2]);
  assert.equal(engine.racers.length, 4);
});

test("yes/no and target prompts are routed to the correct human seat", async () => {
  const yesNoPlayers = [];
  const targetPlayers = [];
  const hooks = makeHooks(() => 0.5);
  hooks.isHumanPlayer = player => player === 3;
  hooks.askYesNo = async player => { yesNoPlayers.push(player); return true; };
  hooks.askTarget = async player => { targetPlayers.push(player); return "hare"; };
  const engine = new Engine(hooks);
  assert.equal(await engine.ask({ owner: 3 }, "title", "body", () => false), true);
  const target = await engine.askTarget(
    { owner: 3 }, "target", [{ id: "hare" }], () => null
  );
  assert.equal(target.id, "hare");
  assert.deepEqual(yesNoPlayers, [3]);
  assert.deepEqual(targetPlayers, [3]);
});
