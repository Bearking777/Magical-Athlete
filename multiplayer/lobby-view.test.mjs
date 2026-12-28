import test from "node:test";
import assert from "node:assert/strict";
import { mountMultiplayerLobby } from "./lobby-view.mjs";

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.className = "";
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
  setAttribute(name, value) { this.attributes[name] = value; }
  click() { for (const callback of this.listeners.click || []) callback(); }
  input(value) {
    this.value = value;
    for (const callback of this.listeners.input || []) callback();
  }
  all() { return [this, ...this.children.flatMap(child => child.all())]; }
  findButton(label) { return this.all().find(node => node.tagName === "button" && node.textContent === label); }
  findInput(label) {
    return this.all().find(node => node.tagName === "label" &&
      node.textContent === label)?.children.find(node => node.tagName === "input");
  }
}
class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName, this); }
}
function fixture(initial = {}) {
  const doc = new FakeDocument();
  const root = new FakeElement("main", doc);
  let state = {
    connection: "disconnected", identity: null, room: null,
    pendingPrompt: null, error: null, matchStatus: null, standings: null,
    ...initial,
  };
  const listeners = new Set();
  const calls = [];
  const controller = {
    getState: () => structuredClone(state),
    subscribe(callback) { listeners.add(callback); callback(structuredClone(state)); return () => listeners.delete(callback); },
    connect: () => { calls.push(["connect"]); },
    createRoom: (...args) => calls.push(["createRoom", ...args]),
    joinRoom: (...args) => calls.push(["joinRoom", ...args]),
    setReady: (...args) => calls.push(["setReady", ...args]),
    startRoom: () => calls.push(["startRoom"]),
    leaveRoom: () => calls.push(["leaveRoom"]),
    respondToPrompt: value => calls.push(["respondToPrompt", value]),
  };
  return {
    root, calls, controller,
    setState(next) { state = { ...state, ...next }; for (const cb of [...listeners]) cb(structuredClone(state)); },
  };
}

test("renders connection and private-room creation without injecting HTML", () => {
  const f = fixture();
  const view = mountMultiplayerLobby({ root: f.root, controller: f.controller });
  assert.ok(f.root.findButton("CONNECT"));
  f.root.findButton("CONNECT").click();
  assert.deepEqual(f.calls[0], ["connect"]);
  f.setState({ connection: "authenticated", identity: { playerId: "p1", displayName: "<img src=x>" } });
  assert.equal(f.root.all().some(node => node.tagName === "img"), false);
  assert.ok(f.root.all().some(node => node.textContent === "Signed in as <img src=x>"));
  const name = f.root.findInput("Display name");
  name.input("Alice");
  f.root.findButton("CREATE ROOM").click();
  assert.deepEqual(f.calls.at(-1), ["createRoom", "Alice"]);
  view.dispose();
  assert.equal(f.root.children.length, 0);
});

test("renders room readiness and host start controls from authoritative room state", () => {
  const f = fixture({ connection: "authenticated", identity: { playerId: "p1", displayName: "Alice" } });
  mountMultiplayerLobby({ root: f.root, controller: f.controller });
  f.setState({ room: {
    roomId: "r1", code: "K7M4Q9", status: "waiting", hostPlayerId: "p1",
    players: [
      { playerId: "p1", displayName: "Alice", seat: 0, ready: true, connected: true },
      { playerId: "p2", displayName: "Bob", seat: 1, ready: true, connected: true },
    ],
  } });
  assert.ok(f.root.all().some(node => node.textContent === "Room code: K7M4Q9"));
  const start = f.root.findButton("START MATCH");
  assert.equal(start.disabled, false);
  start.click();
  assert.deepEqual(f.calls.at(-1), ["startRoom"]);
});

test("only renders prompt choices supplied by the server and submits the chosen value", () => {
  const f = fixture({ connection: "authenticated", identity: { playerId: "p1" } });
  mountMultiplayerLobby({ root: f.root, controller: f.controller });
  f.setState({ pendingPrompt: {
    type: "draft.pick", turnId: "turn-1", message: "Choose a racer",
    allowedChoices: ["racer-a", "racer-b"],
  } });
  assert.ok(f.root.findButton("racer-a"));
  f.root.findButton("racer-b").click();
  assert.deepEqual(f.calls.at(-1), ["respondToPrompt", "racer-b"]);
});

test("surfaces errors as accessible alerts and catches rejected UI actions", async () => {
  const f = fixture({ error: { code: "ROOM_FULL", message: "Room is full." } });
  let reported;
  const controller = { ...f.controller, connect: () => Promise.reject(new Error("offline")) };
  mountMultiplayerLobby({ root: f.root, controller, onError: error => { reported = error; } });
  const alert = f.root.all().find(node => node.attributes.role === "alert");
  assert.equal(alert.textContent, "Room is full.");
  f.root.findButton("CONNECT").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reported.message, "offline");
});


test("loads and renders authenticated personal statistics and aggregate leaderboard", async () => {
  const f = fixture({
    connection: "authenticated",
    identity: { playerId: "p1", displayName: "Alice" },
  });
  let leaderboardCalls = 0;
  let personalCalls = 0;
  const view = mountMultiplayerLobby({
    root: f.root,
    controller: f.controller,
    loadLeaderboard: async () => {
      leaderboardCalls++;
      return [
        { rank: 1, displayName: "Alice", wins: 3, matchesPlayed: 5, totalPoints: 24, averageRank: 1.4 },
        { rank: 1, displayName: "Bob", wins: 3, matchesPlayed: 5, totalPoints: 24, averageRank: 1.6 },
      ];
    },
    loadMyStats: async () => {
      personalCalls++;
      return { matchesPlayed: 5, wins: 3, totalPoints: 24, averageRank: 1.4 };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(leaderboardCalls, 1);
  assert.equal(personalCalls, 1);
  assert.ok(f.root.all().some(node => node.textContent.includes("Your record: 3 wins / 5 matches")));
  assert.ok(f.root.all().some(node => node.textContent.includes("#1 Alice — 3 wins · 24 points")));
  assert.ok(f.root.all().some(node => node.textContent.includes("#1 Bob — 3 wins · 24 points")));
  f.root.findButton("REFRESH STATS").click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(leaderboardCalls, 2);
  assert.equal(personalCalls, 2);
  view.dispose();
});

test("shows a safe stats error without breaking the lobby", async () => {
  const f = fixture({
    connection: "authenticated",
    identity: { playerId: "p1", displayName: "Alice" },
  });
  mountMultiplayerLobby({
    root: f.root,
    controller: f.controller,
    loadLeaderboard: async () => { throw new Error("Stats temporarily unavailable."); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(f.root.all().some(node => node.textContent === "Stats temporarily unavailable."));
  assert.ok(f.root.findButton("LOAD STATS"));
});
