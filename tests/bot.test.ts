import { describe, expect, it } from "vitest";
import { liarsDiceAdapter } from "../src/game/adapter.js";
import { chooseBotCommand } from "../src/game/bot.js";
import { createCryptoRng } from "../src/game/random.js";
import {
  addPlayer,
  applyCommand,
  createInitialGameState,
  MAX_PLAYERS,
} from "../src/game/rules.js";
import { RoomManager } from "../src/room/manager.js";

describe("computer players (bots)", () => {
  it("allows the host to add and remove up to MAX_PLAYERS bots in the lobby", () => {
    const rng = createCryptoRng();
    let state = createInitialGameState("host", "Carl");

    // Add 3 bots (total 4 players)
    for (let i = 0; i < MAX_PLAYERS - 1; i += 1) {
      const added = applyCommand(state, "host", { type: "add_bot" }, rng);
      expect(added.ok).toBe(true);
      if (added.ok) state = added.state;
    }
    expect(state.players).toHaveLength(4);
    expect(state.players.filter((p) => p.isBot)).toHaveLength(3);

    // 5th player rejected
    const overflow = applyCommand(state, "host", { type: "add_bot" }, rng);
    expect(overflow.ok).toBe(false);
    if (!overflow.ok) expect(overflow.code).toBe("ROOM_FULL");

    // Remove one bot
    const botId = state.players.find((p) => p.isBot)!.id;
    const removed = applyCommand(
      state,
      "host",
      { type: "remove_bot", playerId: botId },
      rng,
    );
    expect(removed.ok).toBe(true);
    if (removed.ok) state = removed.state;
    expect(state.players).toHaveLength(3);

    // Cannot remove a human player via remove_bot
    const removeHuman = applyCommand(
      state,
      "host",
      { type: "remove_bot", playerId: "host" },
      rng,
    );
    expect(removeHuman.ok).toBe(false);
    if (!removeHuman.ok) expect(removeHuman.code).toBe("NOT_A_BOT");
  });

  it("blocks non-host players from adding or removing bots", () => {
    const rng = createCryptoRng();
    let state = createInitialGameState("host", "Carl");
    const joined = addPlayer(state, "p2", "Ben");
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    state = joined.state;

    const nonHostAdd = applyCommand(state, "p2", { type: "add_bot" }, rng);
    expect(nonHostAdd.ok).toBe(false);
    if (!nonHostAdd.ok) expect(nonHostAdd.code).toBe("NOT_HOST");
  });

  it("plays a complete 1-human + 3-bot game with only legal bot moves through RoomManager", () => {
    const rng = createCryptoRng();
    const { room, hostId } = RoomManager.create("BOT123", "Carl", liarsDiceAdapter);

    // Add 3 computer players
    expect(room.handleCommand(hostId, { type: "add_bot" }).ok).toBe(true);
    expect(room.handleCommand(hostId, { type: "add_bot" }).ok).toBe(true);
    expect(room.handleCommand(hostId, { type: "add_bot" }).ok).toBe(true);
    expect(room.state.players).toHaveLength(4);

    // Bots show as connected in player view
    const lobbyView = room.getViewForPlayer(hostId);
    expect(lobbyView.players.filter((p) => p.isBot).every((p) => p.connected)).toBe(true);

    // Start game
    expect(room.handleCommand(hostId, { type: "start" }).ok).toBe(true);

    // Simulate full game until a winner is determined
    let steps = 0;
    while (room.state.phase !== "finished") {
      steps += 1;
      expect(steps).toBeLessThan(1000);

      if (room.state.phase === "bidding") {
        const activeId = room.state.currentPlayerId!;
        const active = room.state.players.find((p) => p.id === activeId)!;
        if (active.isBot) {
          const cmd = chooseBotCommand(room.state, active.id, rng);
          expect(cmd).not.toBeNull();
          const res = room.handleInternalCommand(active.id, cmd!);
          expect(res.ok).toBe(true);
        } else {
          // Human challenges if possible, otherwise opens with 1 one
          const cmd = room.state.currentBid
            ? ({ type: "challenge" } as const)
            : ({ type: "bid", quantity: 1, face: 1 } as const);
          const res = room.handleCommand(active.id, cmd);
          expect(res.ok).toBe(true);
        }
      } else if (room.state.phase === "reveal") {
        const survivors = room.state.players.filter((p) => p.dice.length > 0);
        for (const p of survivors) {
          if (room.state.phase !== "reveal") break;
          if (p.isBot) {
            const cmd = chooseBotCommand(room.state, p.id, rng);
            if (cmd) {
              expect(room.handleInternalCommand(p.id, cmd).ok).toBe(true);
            }
          } else {
            expect(room.handleCommand(p.id, { type: "ready" }).ok).toBe(true);
          }
        }
      }
    }

    expect(room.state.phase).toBe("finished");
    expect(room.state.winnerId).not.toBeNull();
  });
});
