/**
 * Accessible, dependency-free DOM view for the multiplayer lobby.
 * The host app supplies an authenticated controller and a mount element.
 * All server/user text is assigned through textContent (never HTML).
 */
export function mountMultiplayerLobby({ root, controller, onError = () => {} }) {
  if (!root || typeof root.replaceChildren !== "function" ||
      typeof root.ownerDocument?.createElement !== "function") {
    throw new TypeError("A DOM root element is required.");
  }
  if (!controller || typeof controller.getState !== "function" ||
      typeof controller.subscribe !== "function") {
    throw new TypeError("A subscribable multiplayer lobby controller is required.");
  }
  if (typeof onError !== "function") throw new TypeError("onError must be a function.");

  const doc = root.ownerDocument;
  let displayName = "";
  let roomCode = "";
  let disposed = false;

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
      const prompt = section(shell, "Your turn");
      prompt.append(element("p", state.pendingPrompt.message || "Choose an action to continue."));
      const choices = Array.isArray(state.pendingPrompt.allowedChoices) ? state.pendingPrompt.allowedChoices : [];
      for (const choice of choices) {
        actionButton(prompt, typeof choice === "string" ? choice : JSON.stringify(choice),
          () => controller.respondToPrompt(choice), state.connection !== "authenticated");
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

  const unsubscribe = controller.subscribe(render);
  return Object.freeze({
    render: () => render(controller.getState()),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      root.replaceChildren();
    },
  });
}
