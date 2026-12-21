import { createMultiplayerClientState } from "./client-state.mjs";
import { ACTION_PROTOCOL_VERSION } from "./protocol.mjs";

/** UI-facing controller over the transport and synchronized client state. */
export function createMultiplayerLobbyController({ client, onChange = () => {} }) {
  if (!client || typeof client.connect !== "function" ||
      typeof client.subscribe !== "function" || typeof client.subscribeState !== "function") {
    throw new TypeError("A subscribable multiplayer client is required.");
  }
  if (typeof onChange !== "function") throw new TypeError("onChange must be a function.");

  const listeners = new Set();
  const model = createMultiplayerClientState({ onChange: state => {
    try { onChange(state); } catch { /* observers cannot interrupt controller updates */ }
    for (const listener of [...listeners]) {
      try { listener(state); } catch { /* one view cannot block another */ }
    }
  } });
  const unsubscribeMessages = client.subscribe(message => model.applyMessage(message));
  const unsubscribeState = client.subscribeState(connection => model.setConnection(connection));
  function createActionId() {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
    if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      cryptoApi.getRandomValues(bytes);
      return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }
    throw new Error("A cryptographically secure action ID generator is required.");
  }

  async function connect() {
    model.setConnection("connecting");
    try {
      return await client.connect();
    } catch (error) {
      model.setConnection("disconnected");
      throw error;
    }
  }

  function respondToPrompt(value) {
    const prompt = model.getState().pendingPrompt;
    if (!prompt) throw new Error("There is no active player prompt.");
    if (!Array.isArray(prompt.allowedChoices) ||
        !prompt.allowedChoices.some(choice => Object.is(choice, value))) {
      throw new Error("That response is not one of the server-provided choices.");
    }
    const action = {
      version: ACTION_PROTOCOL_VERSION,
      actionId: createActionId(),
      type: prompt.type,
      playerId: prompt.playerId,
      turnId: prompt.turnId,
      value,
    };
    const sent = client.sendAction(action);
    if (sent) model.clearPendingPrompt(prompt.turnId);
    return sent;
  }

  function dispose({ close = false } = {}) {
    unsubscribeMessages();
    unsubscribeState();
    if (close) client.close();
  }

  return Object.freeze({
    connect,
    close: () => client.close(),
    createRoom: displayName => client.createRoom(displayName),
    joinRoom: (code, displayName) => client.joinRoom(code, displayName),
    setReady: ready => client.setReady(ready),
    startRoom: () => client.startRoom(),
    leaveRoom: () => client.leaveRoom(),
    resync: () => client.resync(),
    respondToPrompt,
    getState: model.getState,
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("listener must be a function.");
      listeners.add(listener);
      listener(model.getState());
      return () => listeners.delete(listener);
    },
    dispose,
  });
}
