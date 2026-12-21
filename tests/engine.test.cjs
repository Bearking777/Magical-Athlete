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


test("Centaur knocks back every racer he passes", async () => {
  const game = makeEngine();
  game.racers = racersAt([["centaur", 0, 5], ["coach", 1, 7], ["hare", 2, 9], ["gunk", 3, 0]]);
  await game.moveRacer(game.racers[0], 5);
  assert.equal(game.racers[0].pos, 10);
  assert.equal(game.racers[1].pos, 5);
  assert.equal(game.racers[2].pos, 7);
});

test("Coach and Gunk movement modifiers combine with Hare's bonus", async () => {
  const game = makeEngine();
  game.racers = racersAt([["hare", 0, 5], ["coach", 1, 5], ["gunk", 2, 0], ["alchemist", 3, 0]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[0].pos, 10);
});

test("Hare skips her main move when she starts alone in the lead", async () => {
  const game = makeEngine();
  game.racers = racersAt([["hare", 0, 10], ["coach", 1, 9], ["gunk", 2, 8], ["alchemist", 3, 7]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[0].pos, 10);
});

test("Rocket Scientist doubles the roll and becomes tripped afterward", async () => {
  const game = makeEngine({ askYesNo: async () => true });
  game.racers = racersAt([["rocket", 0, 0], ["coach", 1, 20], ["gunk", 2, 0], ["alchemist", 3, 0]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[0].pos, 5); // doubled roll, reduced by Gunk
  assert.equal(game.racers[0].tripped, true);
});

test("Romantic advances when another racer stops beside her", async () => {
  const game = makeEngine();
  game.racers = racersAt([["romantic", 0, 2], ["coach", 1, 0], ["gunk", 2, 10], ["alchemist", 3, 15]]);
  await game.moveRacer(game.racers[1], 2);
  assert.equal(game.racers[0].pos, 4);
  assert.equal(game.racers[1].pos, 2);
});

test("Suckerfish can follow a racer leaving its space", async () => {
  const game = makeEngine({ askYesNo: async () => true });
  game.racers = racersAt([["suckerfish", 0, 0], ["coach", 1, 0], ["gunk", 2, 10], ["alchemist", 3, 15]]);
  await game.moveRacer(game.racers[1], 3);
  assert.equal(game.racers[0].pos, 3);
  assert.equal(game.racers[1].pos, 3);
});

test("Scoocher moves one space when another racer's power fires", async () => {
  const game = makeEngine();
  game.racers = racersAt([["scoocher", 0, 0], ["alchemist", 1, 0], ["gunk", 2, 10], ["coach", 3, 15]]);
  await game.powerFired(game.racers[1]);
  assert.equal(game.racers[0].pos, 1);
});


test("Centaur still knocks back racers passed while crossing the finish first", async () => {
  const game = makeEngine();
  game.racers = racersAt([["centaur", 0, 25], ["coach", 1, 27], ["hare", 2, 29], ["gunk", 3, 0]]);
  await game.moveRacer(game.racers[0], 5);
  assert.equal(game.racers[0].finished, true);
  assert.equal(game.racers[1].pos, 25);
  assert.equal(game.racers[2].pos, 27);
});

test("Banana still trips a racer who passes it while finishing first", async () => {
  const game = makeEngine();
  game.racers = racersAt([["hare", 0, 25], ["banana", 1, 27], ["coach", 2, 0], ["gunk", 3, 15]]);
  await game.moveRacer(game.racers[0], 5);
  assert.equal(game.racers[0].finished, true);
  assert.equal(game.racers[0].tripped, true);
});


test("Flip Flop only offers racers on different spaces as swap targets", async () => {
  let offered = [];
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async (_player, _title, candidates) => {
      offered = [...candidates];
      return "alchemist";
    }
  });
  game.racers = racersAt([["flipflop", 0, 0], ["gunk", 1, 0], ["coach", 2, 5], ["alchemist", 3, 10]]);
  await game.takeTurn(game.racers[0]);
  assert.deepEqual(offered.sort(), ["alchemist", "coach"]);
  assert.equal(game.racers[0].pos, 10);
  assert.equal(game.racers[3].pos, 0);
});


test("a complete race ends with two finishers and awards the correct places", async () => {
  const game = makeEngine({ roll: async () => 3 });
  game.raceIndex = 0;
  game.racers = racersAt([
    ["alchemist", 0, 0],
    ["coach", 1, 0],
    ["gunk", 2, 0],
    ["banana", 3, 0]
  ]);
  const awards = await game.runRace();
  assert.equal(game.raceOver, true);
  assert.equal(game.finished.length, 2);
  assert.deepEqual([...game.finished].map(r => r.place), [1, 2]);
  assert.deepEqual([...awards].map(a => a.points), [3, 1]);
  assert.equal(game.scores.reduce((sum, score) => sum + score, 0), 4);
});


test("Alchemist can turn a low roll into a move of four", async () => {
  const game = makeEngine({ roll: async () => 2, askYesNo: async () => true });
  game.racers = racersAt([["alchemist", 0, 0], ["coach", 1, 10], ["hare", 2, 15], ["banana", 3, 20]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[0].pos, 4);
});

test("Cheerleader rallies the last-place racer before her own turn", async () => {
  const game = makeEngine({ askYesNo: async () => true });
  game.racers = racersAt([["cheerleader", 0, 5], ["gunk", 1, 0], ["coach", 2, 4], ["alchemist", 3, 3]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 2);
  assert.equal(game.racers[0].pos, 8);
});

test("Hypnotist warps a selected racer onto his space before moving", async () => {
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async () => "coach"
  });
  game.racers = racersAt([["hypnotist", 0, 5], ["coach", 1, 10], ["gunk", 2, 0], ["alchemist", 3, 15]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 5);
  assert.equal(game.racers[0].pos, 8); // Coach +1 cancels Gunk -1
});

test("Duelist wins a tied duel and advances two spaces", async () => {
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async () => "coach",
    roll: async () => 4
  });
  game.racers = racersAt([["duelist", 0, 5], ["coach", 1, 5], ["gunk", 2, 0], ["alchemist", 3, 15]]);
  await game.resolveStop(game.racers[1]);
  assert.equal(game.racers[0].pos, 7);
  assert.equal(game.racers[1].pos, 5);
});

test("Legs can skip the roll and move exactly five spaces", async () => {
  const game = makeEngine({ askYesNo: async () => true });
  game.racers = racersAt([["legs", 0, 0], ["coach", 1, 10], ["hare", 2, 15], ["banana", 3, 20]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[0].pos, 5);
});


test("four-race cup completes and awards at least the full placement-point pool", async () => {
  const game = makeEngine({ roll: async () => 3 });
  for (let race = 0; race < 4; race++) {
    game.raceIndex = race;
    game.racers = racersAt([
      ["alchemist", 0, 0],
      ["coach", 1, 0],
      ["gunk", 2, 0],
      ["banana", 3, 0]
    ]);
    await game.runRace();
    assert.equal(game.raceOver, true);
    assert.equal(game.finished.length, 2);
  }
  const placementPoints = [3 + 1, 4 + 2, 4 + 2, 5 + 3].reduce((sum, points) => sum + points, 0);
  assert.ok(game.scores.reduce((sum, score) => sum + score, 0) >= placementPoints);
});


test("final cup heading pluralizes every single champion consistently", () => {
  assert.ok(html.includes('WIN${winners.length===1?"S":""} THE CUP!'));
});


test("every engine event has a matching presentation handler", () => {
  const engineSource = match[1];
  const emitted = new Set([...engineSource.matchAll(/\.ev\("([^"]+)"/g)].map(m => m[1]));
  const handled = new Set([...html.matchAll(/case "([^"]+)"/g)].map(m => m[1]));
  assert.ok(emitted.size > 0);
  for (const event of emitted) assert.ok(handled.has(event), `missing presentation handler for ${event}`);
});


test("the complete browser application script parses cleanly", () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(m => m[1].trim())
    .filter(Boolean);
  assert.ok(scripts.length > 0, "the game should contain an inline application script");
  for (const [index, source] of scripts.entries()) {
    assert.doesNotThrow(
      () => new vm.Script(source, { filename: `magical-athlete-inline-${index}.js` })
    );
  }
});


test("Coach gives every racer on his space a one-space main-move bonus", async () => {
  const game = makeEngine({ roll: async () => 3 });
  game.racers = racersAt([["coach", 0, 5], ["alchemist", 1, 5], ["hare", 2, 0], ["banana", 3, 15]]);
  await game.takeTurn(game.racers[1]);
  assert.equal(game.racers[1].pos, 9);
});

test("Gunk reduces every other racer's move by one without creating negative movement", async () => {
  const logs = [];
  const game = makeEngine({ roll: async () => 1, say: text => logs.push(text) });
  game.racers = racersAt([["gunk", 0, 10], ["romantic", 1, 0], ["hare", 2, 15], ["banana", 3, 20]]);
  await game.takeTurn(game.racers[1]);
  assert.match(logs.join(" "), /rolls 1/);
  assert.equal(game.racers[1].pos, 0);
});


test("mobile canvas input cleans up cancelled pointers and responds to viewport changes", () => {
  assert.ok(html.includes('app.view.addEventListener("pointerdown"'));
  assert.ok(html.includes('app.view.addEventListener("pointerup",endPointer)'));
  assert.ok(html.includes('app.view.addEventListener("pointercancel",endPointer)'));
  assert.ok(html.includes('addEventListener("resize",onResize)'));
  assert.ok(html.includes('visualViewport.addEventListener("resize",onResize)'));
  assert.ok(html.includes('addEventListener("orientationchange"'));
});

test("reduced-motion preference lowers particle and ambient animation intensity", () => {
  assert.ok(html.includes('matchMedia("(prefers-reduced-motion: reduce)")'));
  assert.ok(html.includes("if(RM)n=Math.ceil(n/3)"));
  assert.ok(html.includes("if(!v.moving&&v.wrap.visible&&!RM)"));
});


test("M.O.U.T.H. does not eat anyone when two companions share its stop", async () => {
  const game = makeEngine();
  game.racers = racersAt([["mouth", 0, 5], ["coach", 1, 5], ["hare", 2, 5], ["gunk", 3, 7]]);
  await game.resolveStop(game.racers[0]);
  assert.equal(game.racers.some(r => r.eliminated), false);
  assert.equal(game.active().length, 4);
});

test("landing exactly on Banana's space does not count as passing it", async () => {
  const game = makeEngine();
  game.racers = racersAt([["legs", 0, 4], ["banana", 1, 6], ["coach", 2, 0], ["gunk", 3, 10]]);
  await game.moveRacer(game.racers[0], 2);
  assert.equal(game.racers[0].pos, 6);
  assert.equal(game.racers[0].tripped, false);
});


test("PixiJS has a secondary CDN fallback if the primary CDN is unavailable", () => {
  assert.ok(html.includes("https://cdnjs.cloudflare.com/ajax/libs/pixi.js/7.4.2/pixi.min.js"));
  assert.ok(html.includes("https://cdn.jsdelivr.net/npm/pixi.js@7.4.2/dist/pixi.min.js"));
  assert.ok(html.includes("if(!window.PIXI)document.write"));
});


test("racer selection cards are native keyboard-accessible buttons", () => {
  assert.ok(html.includes('return `<button type="button" class="card ${cls}"'));
  assert.ok(html.includes('aria-pressed="false"'));
  assert.ok(html.includes('c.setAttribute("aria-pressed",c.dataset.id===sel?"true":"false")'));
});


test("racer selection cards are real buttons and expose their selected state to assistive technology", () => {
  assert.ok(html.includes('<button type="button" class="card ${cls}"'));
  assert.ok(html.includes('aria-pressed="false"'));
  assert.ok(html.includes('c.setAttribute("aria-pressed",c.dataset.id===sel?"true":"false")'));
  assert.ok(html.includes('c.classList.toggle("selected",c.dataset.id===sel);'));
});


test("tripped Cheerleader still rallies the back of the pack but skips her main move", async () => {
  const game = makeEngine({ askYesNo: async () => true, roll: async () => 3 });
  game.racers = racersAt([["cheerleader", 0, 5], ["gunk", 1, 0], ["coach", 2, 4], ["alchemist", 3, 3]]);
  game.racers[0].tripped = true;
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 2);
  assert.equal(game.racers[0].pos, 6);
  assert.equal(game.racers[0].tripped, false);
});

test("tripped Hypnotist can warp a target but skips his main move", async () => {
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async () => "coach",
    roll: async () => 3
  });
  game.racers = racersAt([["hypnotist", 0, 5], ["coach", 1, 10], ["gunk", 2, 0], ["alchemist", 3, 15]]);
  game.racers[0].tripped = true;
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 5);
  assert.equal(game.racers[0].pos, 5);
  assert.equal(game.racers[0].tripped, false);
});


test("the complete 17-racer roster has names, power descriptions, and ratings", () => {
  assert.equal(Object.keys(RACERS).length, 17);
  for (const [id, racer] of Object.entries(RACERS)) {
    assert.ok(id.length > 0);
    assert.ok(racer.name, `${id} is missing its display name`);
    assert.ok(racer.power, `${id} is missing its power description`);
    assert.ok(Number.isFinite(racer.rating), `${id} is missing its rating`);
  }
});


test("standings sort players by score and preserve tied scores", () => {
  const game = makeEngine();
  game.scores = [5, 9, 9, 2];
  const standings = game.standings();
  assert.deepEqual([...standings].map(row => row.player), [1, 2, 0, 3]);
  assert.equal(standings[0].score, standings[1].score);
  assert.equal(standings[0].score, 9);
});


test("Hypnotist cannot warp another racer onto Huge Baby's occupied space", async () => {
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async () => "coach",
    roll: async () => 3
  });
  game.racers = racersAt([["hypnotist", 0, 5], ["baby", 1, 5], ["coach", 2, 10], ["gunk", 3, 0]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 5);
  assert.equal(game.racers[2].pos, 4);
});

test("Flip Flop cannot swap onto Huge Baby's occupied space", async () => {
  const game = makeEngine({
    askYesNo: async () => true,
    askTarget: async () => "coach"
  });
  game.racers = racersAt([["flipflop", 0, 4], ["baby", 1, 5], ["coach", 2, 5], ["gunk", 3, 0]]);
  await game.takeTurn(game.racers[0]);
  assert.equal(game.racers[1].pos, 5);
  assert.notEqual(game.racers[0].pos, game.racers[1].pos);
});


test("Huge Baby does not block the Start or Finish spaces", async () => {
  const game = makeEngine();
  game.racers = racersAt([["baby", 0, 0], ["legs", 1, 1], ["coach", 2, 28], ["gunk", 3, 10]]);
  await game.moveRacer(game.racers[1], -1);
  assert.equal(game.racers[1].pos, 0);
  game.racers[0].pos = 29;
  await game.moveRacer(game.racers[2], 2);
  assert.equal(game.racers[2].pos, FINISH);
  assert.equal(game.racers[2].finished, true);
});

test("Banana does not trip a racer who lands exactly on its space", async () => {
  const game = makeEngine();
  game.racers = racersAt([["legs", 0, 4], ["banana", 1, 5], ["coach", 2, 0], ["gunk", 3, 10]]);
  await game.moveRacer(game.racers[0], 1);
  assert.equal(game.racers[0].pos, 5);
  assert.equal(game.racers[0].tripped, false);
});


test("a sole survivor is recorded as the winner and closes the race", async () => {
  const events = [];
  const game = makeEngine({ event: async (type, data) => events.push({ type, data }) });
  game.racers = racersAt([
    ["mouth", 0, 5],
    ["coach", 1, 4],
    ["hare", 2, 3],
    ["gunk", 3, 2]
  ]);
  game.racers[0].eliminated = true;
  game.racers[1].eliminated = true;
  game.racers[2].eliminated = true;
  const awards = await game.runRace();
  assert.equal(game.raceOver, true);
  assert.equal(game.finished.length, 1);
  assert.equal(game.finished[0].id, "gunk");
  assert.equal(game.finished[0].place, 1);
  assert.equal(game.finished[0].pos, FINISH);
  assert.ok(events.some(event => event.type === "finish" && event.data.racer === "gunk" && event.data.survival));
  assert.deepEqual([...awards].map(a => a.points), [3]);
});

test("a sole survivor after one finisher is awarded second and closes the race", async () => {
  const events = [];
  const game = makeEngine({ event: async (type, data) => events.push({ type, data }) });
  game.racers = racersAt([
    ["mouth", 0, FINISH],
    ["coach", 1, 4],
    ["hare", 2, 3],
    ["gunk", 3, 2]
  ]);
  game.racers[0].finished = true;
  game.racers[0].place = 1;
  game.finished = [game.racers[0]];
  game.racers[1].eliminated = true;
  game.racers[2].eliminated = true;
  const awards = await game.runRace();
  assert.equal(game.raceOver, true);
  assert.deepEqual([...game.finished].map(r => [r.id, r.place]), [["mouth", 1], ["gunk", 2]]);
  assert.equal(game.finished[1].pos, FINISH);
  assert.ok(events.some(event => event.type === "finish" && event.data.racer === "gunk" && event.data.survival));
  assert.deepEqual([...awards].map(a => a.points), [3, 1]);
});


test("Huge Baby blocks an exact landing one space before the finish", async () => {
  const game = makeEngine();
  game.racers = racersAt([
    ["baby", 0, 29],
    ["legs", 1, 28],
    ["coach", 2, 10],
    ["gunk", 3, 5]
  ]);
  await game.moveRacer(game.racers[1], 1);
  assert.equal(game.racers[1].pos, 28);
  assert.equal(game.racers[1].finished, false);
  assert.equal(game.raceOver, false);
});


test("the turn safety limit closes a stalled race cleanly", async () => {
  const events = [];
  const game = makeEngine({ event: async (type, data) => events.push({ type, data }) });
  game.racers = racersAt([
    ["coach", 0, 2],
    ["hare", 1, 3],
    ["gunk", 2, 4],
    ["banana", 3, 5]
  ]);
  game.takeTurn = async () => {};
  const awards = await game.runRace();
  assert.equal(game.raceOver, true);
  assert.equal(awards.length, 0);
  assert.ok(events.some(event => event.type === "raceEnd"));
});


test("seeded full-cup simulations preserve race and scoring invariants", async () => {
  let seed = 0x5eed1234;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const originalMath = sandbox.Math;
  const engineMath = Object.create(Math);
  engineMath.random = random;
  sandbox.Math = engineMath;
  try {
    for (let cup = 0; cup < 12; cup++) {
      const game = makeEngine({
        wait: async () => {},
        roll: async () => 1 + Math.floor(random() * 6),
        askYesNo: async () => false,
        askTarget: async () => null,
        askPick: async (_player, candidates) => candidates[0]
      });
      await game.draft();
      assert.equal(game.teams.flat().length, 16, `cup ${cup}: draft size`);
      for (let race = 0; race < 4; race++) {
        game.raceIndex = race;
        await game.pickRacers();
        assert.equal(new Set(game.racers.map(r => r.id)).size, 4, `cup ${cup}, race ${race}: unique racers`);
        const awards = await game.runRace();
        assert.equal(game.raceOver, true, `cup ${cup}, race ${race}: race closes`);
        assert.ok(game.finished.length <= 2, `cup ${cup}, race ${race}: at most two finishers`);
        assert.deepEqual(
          game.finished.map(r => r.place),
          game.finished.map((_, i) => i + 1),
          `cup ${cup}, race ${race}: contiguous finish places`
        );
        for (const racer of game.finished) {
          assert.equal(racer.pos, FINISH, `cup ${cup}, race ${race}: finisher at END`);
          assert.equal(racer.eliminated, false);
        }
        assert.equal(awards.length, game.finished.length);
        for (const award of awards) {
          assert.equal(award.points, award.place === 1 ? [3, 4, 4, 5][race] : [1, 2, 2, 3][race]);
          assert.ok(Number.isInteger(award.player) && award.player >= 0 && award.player < 4);
        }
      }
      assert.equal(game.used.every((used, player) =>
        used.length === 4 && new Set(used).size === 4 &&
        used.every(id => game.teams[player].includes(id))), true, `cup ${cup}: racer rotation`);
      assert.equal(game.scores.every(score => Number.isInteger(score) && score >= 0), true);
    }
  } finally {
    sandbox.Math = originalMath;
  }
});
