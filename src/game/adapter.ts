import {
  addPlayer,
  applyCommand,
  buildPlayerView,
  createInitialGameState,
  isValidDie,
} from "./rules.js";
import type { Command, GameState, PlayerView } from "./types.js";
import type { GameAdapter } from "../room/protocol.js";

function validateLiarsDiceCommand(raw: unknown): Command | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  switch (obj["type"]) {
    case "start":
      return { type: "start" };
    case "challenge":
      return { type: "challenge" };
    case "ready":
      return { type: "ready" };
    case "rematch":
      return { type: "rematch" };
    case "bid": {
      const quantity = obj["quantity"];
      const face = obj["face"];
      if (
        typeof quantity === "number" &&
        Number.isInteger(quantity) &&
        isValidDie(face)
      ) {
        return { type: "bid", quantity, face };
      }
      return null;
    }
    default:
      return null;
  }
}

export const liarsDiceAdapter: GameAdapter<GameState, Command, PlayerView> = {
  gameId: "liars-dice",
  createInitialState: createInitialGameState,
  addPlayer,
  applyCommand,
  buildView: buildPlayerView,
  getRevision: (state) => state.revision,
  getPlayerIds: (state) => state.players.map((p) => p.id),
  validateCommand: validateLiarsDiceCommand,
};
