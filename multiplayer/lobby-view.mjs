const RACER_NAMES = Object.freeze({
  alchemist:"Alchemist", baby:"Huge Baby", banana:"Banana", centaur:"Centaur",
  cheerleader:"Cheerleader", coach:"Coach", duelist:"Duelist", flipflop:"Flip Flop",
  gunk:"Gunk", hare:"Hare", hypnotist:"Hypnotist", legs:"Legs", mouth:"M.O.U.T.H.",
  rocket:"Rocket Scientist", romantic:"Romantic", scoocher:"Scoocher", suckerfish:"Suckerfish",
});

export function formatPromptHeading(prompt) {
  const metadata = prompt?.metadata || {};
  if (typeof metadata.title === "string" && metadata.title.trim()) return metadata.title;
  if (prompt?.type === "draft.pick") return `Draft round ${Number(metadata.round || 0) + 1}: choose a racer`;
  if (prompt?.type === "race.pick") return `Choose a racer for race ${Number(metadata.raceIndex || 0) + 1}`;
  if (prompt?.type === "roll.request") return "Your turn — roll the dice";
  if (prompt?.type === "power.confirm") return "Special ability";
  if (prompt?.type === "power.target") return "Choose a target";
  return "Your turn";
}

export function formatPromptBody(prompt) {
  const metadata = prompt?.metadata || {};
  if (typeof metadata.body === "string" && metadata.body.trim()) return metadata.body;
  if (prompt?.type === "roll.request") return "Tap ROLL to let the server roll for your racer.";
  if (prompt?.type === "draft.pick") return "Choose one racer for your team.";
  if (prompt?.type === "race.pick") return "Choose which racer will compete in this race.";
  if (prompt?.type === "power.target") return "Choose one of the available targets.";
  return "Choose an action to continue.";
}

export function formatPromptChoice(prompt, choice) {
  if (typeof choice === "boolean") {
    if (prompt?.type === "roll.request") return "ROLL";
    return choice ? "YES" : "NO";
  }
  if (typeof choice === "string") return RACER_NAMES[choice] || choice;
  return String(choice);
}

/**
 * Accessible, dependency-free DOM view for the multiplayer lobby.
 * The host app supplies an authenticated controller and a mount element.
 * All server/user text is assigned through textContent (never HTML).
 */
export function mountMultiplayerLobby({ root, controller, onError = () => {}, loadLeaderboard = null, loadMyStats = null }) {
  if (!root || typeof root.replaceChildren !== "function" ||
      typeof root.ownerDocument?.createElement !== "function") {
    throw new TypeError("A DOM root element is required.");
  }
  if (!controller || typeof controller.getState !== "function" ||
      typeof controller.subscribe !== "function") {
    throw new TypeError("A subscribable multiplayer lobby controller is required.");
  }
  if (typeof onError !== "function") throw new TypeError("onError must be a function.");
  if (loadLeaderboard !== null && typeof loadLeaderboard !== "function") throw new TypeError("loadLeaderboard must be a function.");
  if (loadMyStats !== null && typeof loadMyStats !== "function") throw new TypeError("loadMyStats must be a function.");

  const doc = root.ownerDocument;
  if (doc.head && !doc.getElementById("ma-multiplayer-lobby-styles")) {
    const style = doc.createElement("style");
    style.id = "ma-multiplayer-lobby-styles";
    style.textContent = `
      .ma-multiplayer-lobby{box-sizing:border-box;max-width:560px;max-height:90dvh;overflow:auto;margin:auto;padding:20px;background:#fff8e8;color:#302016;border:4px solid #6b4423;border-radius:20px;box-shadow:0 16px 60px #0008;font:16px/1.45 system-ui,sans-serif}
      .ma-multiplayer-lobby *{box-sizing:border-box}
      .ma-multiplayer-lobby h1{font-size:24px;margin:0 0 8px;font-weight:900;letter-spacing:.04em}
      .ma-multiplayer-lobby h2{font-size:17px;margin:0 0 10px}
      .ma-multiplayer-section{margin:14px 0;padding:14px;background:#f4e4c7;border:2px solid #b88a55;border-radius:14px}
      .ma-multiplayer-label{display:block;margin:8px 0;font-weight:700}
      .ma-multiplayer-label input{display:block;width:100%;margin-top:4px;padding:11px;border:2px solid #8b6845;border-radius:9px;font:inherit;background:white;color:#24180f}
      .ma-multiplayer-button{margin:5px 6px 5px 0;padding:11px 15px;border:2px solid #4d2c1b;border-radius:999px;background:#6b4423;color:#fff;font:700 14px system-ui;cursor:pointer;min-height:44px}
      .ma-multiplayer-button:disabled{opacity:.45;cursor:not-allowed}
      .ma-multiplayer-error{padding:10px;background:#ffe1dc;border:1px solid #b3261e;border-radius:8px;color:#781b16}
      .ma-multiplayer-room-code{font-size:24px;font-weight:900;letter-spacing:.16em}
      .ma-multiplayer-lobby li{margin:5px 0}
      #ma-multiplayer-root{position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:16px;background:#160e0bbd}
      #ma-multiplayer-close{position:fixed;z-index:10002;top:max(12px,env(safe-area-inset-top));right:12px;min-width:44px;min-height:44px;border:2px solid #fff;border-radius:50%;background:#302016;color:#fff;font-size:24px}
      @media(max-width:520px){.ma-multiplayer-lobby{max-height:86dvh;padding:15px}.ma-multiplayer-lobby h1{font-size:21px}}
    `;
    doc.head.append(style);
  }
  let displayName = "";
  let roomCode = "";
  let disposed = false;
  let leaderboardRows = null;
  let ownStats = null;
  let statsError = null;
  let statsLoading = false;
  let statsLoaded = false;
  let statsRequest = 0;
  let statsIdentity = null;

  function element(tag, text, className) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }
  function actionButton(parent, label, action, disabled = false) {
    const button = element("button", label, "ma-multiplayer-button");
    button.type = "button";
    button.disabled = disabled;
    button.addEventListener("click", () => {
      if (disposed || button.disabled) return;
      try {
        const result = action();
        if (result && typeof result.then === "function") result.catch(onError);
      } catch (error) { onError(error); }
    });
    parent.append(button);
    return button;
  }
  function textInput(parent, labelText, value, onInput, maxLength = 24) {
    const label = element("label", labelText, "ma-multiplayer-label");
    const input = element("input");
    input.type = "text";
    input.value = value;
    input.maxLength = maxLength;
    input.autocomplete = "off";
    input.addEventListener("input", () => onInput(input.value));
    label.append(input);
    parent.append(label);
    return input;
  }
  function section(parent, heading) {
    const block = element("section", undefined, "ma-multiplayer-section");
    block.append(element("h2", heading));
    parent.append(block);
    return block;
  }

  async function refreshStats() {
    if (disposed || statsLoading || (!loadLeaderboard && !loadMyStats)) return;
    if (controller.getState().connection !== "authenticated") return;
    const request = ++statsRequest;
    statsLoading = true;
    statsError = null;
    render(controller.getState());
    try {
      const [board, personal] = await Promise.all([
        loadLeaderboard ? loadLeaderboard() : Promise.resolve(null),
        loadMyStats ? loadMyStats() : Promise.resolve(null),
      ]);
      if (disposed || request !== statsRequest) return;
      if (board !== null && !Array.isArray(board)) throw new TypeError("Leaderboard data is malformed.");
      leaderboardRows = board;
      ownStats = personal;
      statsLoaded = true;
    } catch (error) {
      if (disposed || request !== statsRequest) return;
      statsError = error instanceof Error ? error.message : "Could not load player statistics.";
    } finally {
      if (!disposed && request === statsRequest) {
        statsLoading = false;
        render(controller.getState());
      }
    }
  }

  function render(state) {
    if (disposed) return;
    const shell = element("div", undefined, "ma-multiplayer-lobby");
    const heading = element("header");
    heading.append(element("h1", "ONLINE MULTIPLAYER"));
    heading.append(element("p", `Connection: ${state.connection}`));
    shell.append(heading);

    if (state.error) {
      const error = element("p", state.error.message || "Something went wrong.", "ma-multiplayer-error");
      error.setAttribute("role", "alert");
      shell.append(error);
    }

    if (state.connection !== "authenticated") {
      const connect = section(shell, "Connect");
      actionButton(connect, state.connection === "connecting" || state.connection === "authenticating"
        ? "CONNECTING…" : "CONNECT", () => controller.connect(),
      ["connecting", "authenticating"].includes(state.connection));
    } else {
      shell.append(element("p", `Signed in as ${state.identity?.displayName || "Player"}`));
    }

    const room = state.room;
    if (!room) {
      const create = section(shell, "Create a private room");
      const createNameInput = textInput(create, "Display name", displayName, value => { displayName = value; });
      const createButton = actionButton(create, "CREATE ROOM", () => controller.createRoom(displayName.trim()),
        state.connection !== "authenticated" || !displayName.trim());
      createNameInput.addEventListener("input", () => {
        createButton.disabled = state.connection !== "authenticated" || !displayName.trim();
      });

      const join = section(shell, "Join a room");
      const joinCodeInput = textInput(join, "Six-character room code", roomCode, value => {
        roomCode = value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 6);
      }, 6);
      const joinButton = actionButton(join, "JOIN ROOM", () => controller.joinRoom(roomCode, displayName.trim()),
        state.connection !== "authenticated" || roomCode.length !== 6 || !displayName.trim());
      const updateJoinDisabled = () => {
        joinButton.disabled = state.connection !== "authenticated" || roomCode.length !== 6 || !displayName.trim();
      };
      joinCodeInput.addEventListener("input", updateJoinDisabled);
      createNameInput.addEventListener("input", updateJoinDisabled);
    } else {
      const lobby = section(shell, "Private room");
      lobby.append(element("p", `Room code: ${room.code}`, "ma-multiplayer-room-code"));
      lobby.append(element("p", `Status: ${room.status}`));
      const players = element("ul");
      for (const player of [...(room.players || [])].sort((a, b) => a.seat - b.seat)) {
        const flags = [player.playerId === room.hostPlayerId ? "Host" : "",
          player.ready ? "Ready" : "Not ready", player.connected ? "Online" : "Disconnected"]
          .filter(Boolean).join(" · ");
        players.append(element("li", `Seat ${player.seat + 1}: ${player.displayName} — ${flags}`));
      }
      lobby.append(players);
      if (room.status === "waiting") {
        actionButton(lobby, "READY", () => controller.setReady(true),
          state.connection !== "authenticated" || !room.players?.some(p => p.playerId === state.identity?.playerId && p.connected && !p.ready));
        actionButton(lobby, "NOT READY", () => controller.setReady(false),
          state.connection !== "authenticated" || !room.players?.some(p => p.playerId === state.identity?.playerId && p.ready));
        const canStart = room.players?.length >= 2 &&
          room.players.every(p => p.connected && p.ready) &&
          room.hostPlayerId === state.identity?.playerId;
        actionButton(lobby, "START MATCH", () => controller.startRoom(),
          state.connection !== "authenticated" || !canStart);
      }
      actionButton(lobby, "LEAVE ROOM", () => controller.leaveRoom(),
        state.connection !== "authenticated" || room.status !== "waiting");
    }

    if (state.pendingPrompt) {
      const activePrompt = state.pendingPrompt;
      const prompt = section(shell, formatPromptHeading(activePrompt));
      prompt.append(element("p", formatPromptBody(activePrompt)));
      const choices = Array.isArray(activePrompt.allowedChoices) ? activePrompt.allowedChoices : [];
      for (const choice of choices) {
        actionButton(prompt, formatPromptChoice(activePrompt, choice),
          () => controller.respondToPrompt(choice), state.connection !== "authenticated");
      }
    }
    if (loadLeaderboard || loadMyStats) {
      const stats = section(shell, "Player statistics & leaderboard");
      if (state.connection !== "authenticated") {
        stats.append(element("p", "Sign in to view player statistics."));
      } else {
        if (ownStats) {
          stats.append(element("p",
            `Your record: ${ownStats.wins} wins / ${ownStats.matchesPlayed} matches · ${ownStats.totalPoints} points · average place ${ownStats.averageRank}`));
        }
        if (loadLeaderboard && Array.isArray(leaderboardRows)) {
          const list = element("ol");
          for (const entry of leaderboardRows) {
            list.append(element("li",
              `#${entry.rank} ${entry.displayName} — ${entry.wins} wins · ${entry.totalPoints} points`));
          }
          if (!leaderboardRows.length) list.append(element("li", "No completed matches yet."));
          stats.append(list);
        }
        if (statsError) {
          const error = element("p", statsError, "ma-multiplayer-error");
          error.setAttribute("role", "alert");
          stats.append(error);
        }
        actionButton(stats, statsLoading ? "LOADING…" : statsLoaded ? "REFRESH STATS" : "LOAD STATS",
          refreshStats, statsLoading || state.connection !== "authenticated");
      }
    }

    if (state.matchStatus === "finished" && Array.isArray(state.standings)) {
      const results = section(shell, "Final standings");
      for (const standing of state.standings) {
        results.append(element("p", `${standing.name}: ${standing.score} points`));
      }
    }
    root.replaceChildren(shell);
  }

  const unsubscribe = controller.subscribe(state => {
    const identity = state.identity?.playerId ?? null;
    if (identity !== statsIdentity) {
      statsIdentity = identity;
      leaderboardRows = null;
      ownStats = null;
      statsError = null;
      statsLoaded = false;
    }
    render(state);
    if (identity && state.connection === "authenticated" && !statsLoaded && !statsLoading &&
        (loadLeaderboard || loadMyStats)) void refreshStats();
  });
  return Object.freeze({
    render: () => render(controller.getState()),
    dispose() {
      if (disposed) return;
      disposed = true;
      statsRequest++;
      unsubscribe();
      root.replaceChildren();
    },
  });
}
