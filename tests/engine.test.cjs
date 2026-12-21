const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const htmlPath = path.join(__dirname, "..", "Magical Athlete — aligned to Figma mockups.html");
const html = fs.readFileSync(htmlPath, "utf8");
const match = html.match(/\/\*ENGINE_START\*\/([\s\S]*?)\/\*ENGINE_END\*\//);
assert.ok(match, "the browser-free game engine markers must exist");

const sandbox = { console, setTimeout, clearTimeout, Math, Promise };
vm.runInNewContext(
  match[1] + "\n;globalThis.__engineTest = { Engine, RACERS, WILD_SPECIALS, FINISH };",
  sandbox,
  { filename: "magical-athlete-engine.js" }
);
const { Engine, RACERS, WILD_SPECIALS, FINISH } = sandbox.__engineTest;

function makeEngine(overrides = {}) {
  const hooks = {
    say() {},
    wait: async () => {},
    event: async () => {},
    roll: async () => 3,
    askYesNo: async () => false,
    askTarget: async () => null,
    askPick: async (_player, candidates) => candidates[0],
    ...overrides
  };
  return new Engine(hooks);
}

function racersAt(entries) {
  return entries.map(([id, owner, pos]) => ({
    id, owner, pos, tripped: false, finished: false, eliminated: false, place: 0
  }));
}

test("draft allocates 16 distinct racers and leaves exactly one out", async () => {
  const game = makeEngine();
  await game.draft();
  const drafted = game.teams.flat();
  assert.equal(drafted.length, 16);
  assert.equal(new Set(drafted).size, 16);
  assert.ok(Object.hasOwn(RACERS, game.leftover));
  assert.ok(!drafted.includes(game.leftover));
  assert.equal(game.teams.every(team => team.length === 4), true);
});

test("each player can use each drafted racer exactly once across four races", async () => {
  const game = makeEngine();
  await game.draft();
  for (let race = 0; race < 4; race++) {
    game.raceIndex = race;
    await game.pickRacers();
    assert.equal(game.racers.length, 4);
    assert.equal(new Set(game.racers.map(r => r.id)).size, 4);
  }
  for (let player = 0; player < 4; player++) {
    assert.equal(game.used[player].length, 4);
    assert.equal([...game.used[player]].sort().join(","), [...game.teams[player]].sort().join(","));
  }
});

test("movement clamps at the finish and the second finisher ends the race", async () => {
  const game = makeEngine();
  game.racers = racersAt([["hare", 0, 27], ["legs", 1, 28], ["coach", 2, 0], ["gunk", 3, 0]]);
  const first = game.racers[0];
  const second = game.racers[1];
  await game.moveRacer(first, 8);
  assert.equal(first.pos, FINISH);
  assert.equal(first.finished, true);
  assert.equal(first.place, 1);
  assert.equal(game.raceOver, false);
  await game.moveRacer(second, 5);
  assert.equal(second.pos, FINISH);
  assert.equal(second.place, 2);
  assert.equal(game.raceOver, true);
});

test("Wild Wilds awards stars, trips on rocks, and resolves arrows", async () => {
  const game = makeEngine();
  game.raceIndex = 1;
  game.racers = racersAt([["hare", 0, 12], ["legs", 1, 9], ["coach", 2, 6], ["gunk", 3, 0]]);
  await game.resolveStop(game.racers[0]);
  assert.equal(game.scores[0], 1);
  await game.resolveStop(game.racers[1]);
  assert.equal(game.racers[1].tripped, true);
  await game.resolveStop(game.racers[2]);
  assert.equal(game.racers[2].pos, 8);
  assert.equal(Object.keys(WILD_SPECIALS).length, 11);
});

test("M.O.U.T.H. eliminates exactly one companion sharing its stop", async () => {
  const game = makeEngine();
  game.racers = racersAt([["mouth", 0, 5], ["coach", 1, 5], ["hare", 2, 7], ["gunk", 3, 9]]);
  await game.resolveStop(game.racers[0]);
  assert.equal(game.racers[1].eliminated, true);
  assert.equal(game.racers[0].eliminated, false);
  assert.equal(game.active().length, 3);
});

test("Huge Baby blocks an exact landing on her space", async () => {
  const game = makeEngine();
  game.racers = racersAt([["legs", 0, 4], ["baby", 1, 6], ["coach", 2, 0], ["gunk", 3, 10]]);
  await game.moveRacer(game.racers[0], 2);
  assert.equal(game.racers[0].pos, 5);
});

test("Banana trips racers that pass over its space", async () => {
  const game = makeEngine();
  game.racers = racersAt([["legs", 0, 4], ["banana", 1, 5], ["coach", 2, 0], ["gunk", 3, 10]]);
  await game.moveRacer(game.racers[0], 2);
  assert.equal(game.racers[0].pos, 6);
  assert.equal(game.racers[0].tripped, true);
});
