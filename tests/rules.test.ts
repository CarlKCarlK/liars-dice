import { describe, expect, it } from "vitest";
import type { Rng } from "../src/game/random.js";
import {
  addPlayer,
  applyCommand,
  buildPlayerView,
  countMatchingDice,
  createInitialGameState,
  getMinimumNextBid,
  isHigherBid,
  STARTING_DICE,
} from "../src/game/rules.js";
import type { Command, Die, GameState } from "../src/game/types.js";

function createScriptedRng(options: {
  nextInts?: number[];
  diceBatches?: Die[][];
}): Rng {
  const nextInts = [...(options.nextInts ?? [])];
  const diceBatches = [...(options.diceBatches ?? [])];
  let tokenCounter = 0;

  return {
    nextInt(maxExclusive: number): number {
      const next = nextInts.shift() ?? 0;
      return next % maxExclusive;
    },
    rollDie(): Die {
      return 1;
    },
    rollDice(count: number): Die[] {
      const batch = diceBatches.shift();
      if (batch) {
        return batch.slice(0, count).sort((a, b) => a - b);
      }
      return Array.from({ length: count }, (_, i) => ((i % 6) + 1) as Die).sort(
        (a, b) => a - b,
      );
    },
    randomToken(): string {
      tokenCounter += 1;
      return `tok_${tokenCounter}`;
    },
  };
}

function mustApply(
  state: GameState,
  playerId: string,
  command: Command,
  rng: Rng,
): GameState {
  const res = applyCommand(state, playerId, command, rng);
  if (!res.ok) {
    throw new Error(`Expected command ${command.type} to succeed, got ${res.code}: ${res.error}`);
  }
  return res.state;
}

function setupLobby(names: string[]): GameState {
  let state = createInitialGameState("p1", names[0]!);
  for (let i = 1; i < names.length; i += 1) {
    const added = addPlayer(state, `p${i + 1}`, names[i]!);
    if (!added.ok) {
      throw new Error(added.error);
    }
    state = added.state;
  }
  return state;
}

describe("bid ordering", () => {
  it("orders bids first by quantity, then by face value", () => {
    expect(isHigherBid({ quantity: 1, face: 1 }, null)).toBe(true);
    expect(
      isHigherBid({ quantity: 2, face: 4 }, { playerId: "p1", quantity: 2, face: 3 }),
    ).toBe(true);
    expect(
      isHigherBid({ quantity: 3, face: 1 }, { playerId: "p1", quantity: 2, face: 6 }),
    ).toBe(true);

    // Equal or lower bids are rejected
    expect(
      isHigherBid({ quantity: 2, face: 4 }, { playerId: "p1", quantity: 2, face: 4 }),
    ).toBe(false);
    expect(
      isHigherBid({ quantity: 2, face: 3 }, { playerId: "p1", quantity: 2, face: 4 }),
    ).toBe(false);
    expect(
      isHigherBid({ quantity: 1, face: 6 }, { playerId: "p1", quantity: 2, face: 1 }),
    ).toBe(false);
    expect(isHigherBid({ quantity: 0, face: 6 }, null)).toBe(false);
  });

  it("computes the exact minimum next legal bid", () => {
    expect(getMinimumNextBid(null, 10)).toEqual({ quantity: 1, face: 1 });
    expect(
      getMinimumNextBid({ playerId: "p1", quantity: 3, face: 4 }, 10),
    ).toEqual({ quantity: 3, face: 5 });
    expect(
      getMinimumNextBid({ playerId: "p1", quantity: 3, face: 6 }, 10),
    ).toEqual({ quantity: 4, face: 1 });
    expect(
      getMinimumNextBid({ playerId: "p1", quantity: 10, face: 6 }, 10),
    ).toBeNull();
  });
});

describe("challenge outcomes and non-wild 1s", () => {
  it("treats 1s as non-wild when counting matching dice", () => {
    const players = [
      { id: "p1", name: "Nanci", dice: [1, 1, 4, 4, 5] as Die[] },
      { id: "p2", name: "Ben", dice: [1, 2, 4, 6, 6] as Die[] },
    ];
    // Only three 4s (the three 1s do NOT count toward 4s)
    expect(countMatchingDice(players, 4)).toBe(3);
    expect(countMatchingDice(players, 1)).toBe(3);
  });

  it("penalizes the challenger when the bid is correct (actual >= quantity)", () => {
    const rng = createScriptedRng({
      nextInts: [0], // p1 starts
      diceBatches: [
        [1, 4, 4, 5, 6], // p1 has two 4s
        [1, 2, 4, 4, 6], // p2 has two 4s -> total four 4s
      ],
    });
    let state = setupLobby(["Nanci", "Ben"]);
    state = mustApply(state, "p1", { type: "start" }, rng);
    state = mustApply(state, "p1", { type: "bid", quantity: 4, face: 4 }, rng);
    state = mustApply(state, "p2", { type: "challenge" }, rng);

    expect(state.phase).toBe("reveal");
    expect(state.lastChallenge?.bidWasCorrect).toBe(true);
    expect(state.lastChallenge?.actualCount).toBe(4);
    expect(state.lastChallenge?.loserId).toBe("p2");
    expect(state.lastChallenge?.nextStarterId).toBe("p2");
    expect(state.players.find((p) => p.id === "p1")?.dice).toHaveLength(5);
    expect(state.players.find((p) => p.id === "p2")?.dice).toHaveLength(4);
  });

  it("penalizes the bidder when the bid is false (actual < quantity)", () => {
    const rng = createScriptedRng({
      nextInts: [0],
      diceBatches: [
        [1, 1, 1, 4, 5], // only one 4 (1s are NOT wild)
        [2, 3, 4, 5, 6], // only one 4 -> total two 4s
      ],
    });
    let state = setupLobby(["Nanci", "Ben"]);
    state = mustApply(state, "p1", { type: "start" }, rng);
    state = mustApply(state, "p1", { type: "bid", quantity: 3, face: 4 }, rng);
    state = mustApply(state, "p2", { type: "challenge" }, rng);

    expect(state.phase).toBe("reveal");
    expect(state.lastChallenge?.bidWasCorrect).toBe(false);
    expect(state.lastChallenge?.actualCount).toBe(2);
    expect(state.lastChallenge?.loserId).toBe("p1");
    expect(state.lastChallenge?.nextStarterId).toBe("p1");
    expect(state.players.find((p) => p.id === "p1")?.dice).toHaveLength(4);
    expect(state.players.find((p) => p.id === "p2")?.dice).toHaveLength(5);
  });
});

describe("turn rotation, elimination, spectators, and winner detection", () => {
  it("rotates turns in order, skips eliminated players, and starts next round with next survivor on elimination", () => {
    const rng = createScriptedRng({
      nextInts: [1], // Ben (p2) starts
      diceBatches: [
        [2, 2, 2, 2, 2],
        [3, 3, 3, 3, 3],
        [4, 4, 4, 4, 4],
      ],
    });

    let state = setupLobby(["Nanci", "Ben", "Emi"]);
    state = mustApply(state, "p1", { type: "start" }, rng);
    expect(state.currentPlayerId).toBe("p2");

    // Put p2 down to 1 die to verify elimination & next starter transfer
    state = {
      ...state,
      players: [
        { id: "p1", name: "Nanci", dice: [2, 2] },
        { id: "p2", name: "Ben", dice: [3] },
        { id: "p3", name: "Emi", dice: [4, 4] },
      ],
    };

    // Ben bids impossible 5 sixes, Emi challenges -> Ben loses last die
    state = mustApply(state, "p2", { type: "bid", quantity: 5, face: 6 }, rng);
    expect(state.currentPlayerId).toBe("p3");

    state = mustApply(state, "p3", { type: "challenge" }, rng);
    expect(state.phase).toBe("reveal");
    expect(state.lastChallenge?.loserId).toBe("p2");
    expect(state.lastChallenge?.eliminated).toBe(true);
    // Next surviving player after p2 is p3 (Emi)
    expect(state.lastChallenge?.nextStarterId).toBe("p3");

    // Eliminated player cannot ready up
    const badReady = applyCommand(state, "p2", { type: "ready" }, rng);
    expect(badReady.ok).toBe(false);
    if (!badReady.ok) {
      expect(badReady.code).toBe("SPECTATOR_CANNOT_READY");
    }

    // Surviving players p1 and p3 ready up -> round 2 starts with p3
    state = mustApply(state, "p1", { type: "ready" }, rng);
    expect(state.phase).toBe("reveal");
    state = mustApply(state, "p3", { type: "ready" }, rng);
    expect(state.phase).toBe("bidding");
    expect(state.round).toBe(2);
    expect(state.currentPlayerId).toBe("p3");

    // Turn skips eliminated p2 and goes directly from p3 -> p1 -> p3
    state = mustApply(state, "p3", { type: "bid", quantity: 1, face: 2 }, rng);
    expect(state.currentPlayerId).toBe("p1");
    state = mustApply(state, "p1", { type: "bid", quantity: 1, face: 3 }, rng);
    expect(state.currentPlayerId).toBe("p3");
  });

  it("plays full 2-player, 3-player, and 4-player games to winner detection and supports rematch", () => {
    for (const playerCount of [2, 3, 4]) {
      const names = ["Nanci", "Ben", "Emi", "Leo"].slice(0, playerCount);
      const rng = createScriptedRng({ nextInts: [0, 1] });
      let state = setupLobby(names);
      state = mustApply(state, "p1", { type: "start" }, rng);

      expect(state.players).toHaveLength(playerCount);
      for (const p of state.players) {
        expect(p.dice).toHaveLength(STARTING_DICE);
      }

      // Drive rounds until a single survivor wins
      let safety = 0;
      while (state.phase !== "finished") {
        safety += 1;
        expect(safety).toBeLessThan(100);

        const bidderId = state.currentPlayerId!;
        const totalDice = state.players.reduce((sum, p) => sum + p.dice.length, 0);
        // Make a max-quantity bid on 6s so it always fails (scripted dice cycle 1..6)
        state = mustApply(
          state,
          bidderId,
          { type: "bid", quantity: totalDice, face: 6 },
          rng,
        );

        const challengerId = state.currentPlayerId!;
        state = mustApply(state, challengerId, { type: "challenge" }, rng);

        if (state.phase === "reveal") {
          const survivors = state.players.filter((p) => p.dice.length > 0);
          for (const survivor of survivors) {
            state = mustApply(state, survivor.id, { type: "ready" }, rng);
          }
        }
      }

      expect(state.phase).toBe("finished");
      expect(state.winnerId).not.toBeNull();
      const survivors = state.players.filter((p) => p.dice.length > 0);
      expect(survivors).toHaveLength(1);
      expect(survivors[0]?.id).toBe(state.winnerId);

      // Any player can start a rematch with the same players
      const nonHostId = state.players[1]!.id;
      state = mustApply(state, nonHostId, { type: "rematch" }, rng);
      expect(state.phase).toBe("bidding");
      expect(state.round).toBe(1);
      expect(state.winnerId).toBeNull();
      expect(state.players.every((p) => p.dice.length === STARTING_DICE)).toBe(true);

      // Any player can also restart mid-game back to Round 1 with 5 dice each
      state = mustApply(
        state,
        state.currentPlayerId!,
        { type: "bid", quantity: 1, face: 2 },
        rng,
      );
      state = mustApply(state, nonHostId, { type: "restart" }, rng);
      expect(state.phase).toBe("bidding");
      expect(state.round).toBe(1);
      expect(state.currentBid).toBeNull();
      expect(state.players.every((p) => p.dice.length === STARTING_DICE)).toBe(true);
    }
  });
});

describe("hidden information isolation", () => {
  it("never exposes opponent dice during bidding, and reveals all dice only on reveal/finished", () => {
    const rng = createScriptedRng({
      nextInts: [0],
      diceBatches: [
        [1, 2, 3, 4, 5],
        [6, 6, 6, 6, 6],
        [2, 2, 4, 4, 6],
      ],
    });
    let state = setupLobby(["Nanci", "Ben", "Emi"]);
    state = mustApply(state, "p1", { type: "start" }, rng);

    const p1View = buildPlayerView(state, "p1");
    expect(p1View.lastChallenge).toBeNull();
    expect(p1View.players.find((p) => p.id === "p1")?.dice).toEqual([1, 2, 3, 4, 5]);
    expect(p1View.players.find((p) => p.id === "p2")?.dice).toBeNull();
    expect(p1View.players.find((p) => p.id === "p3")?.dice).toBeNull();
    expect(p1View.players.find((p) => p.id === "p2")?.diceCount).toBe(5);

    // Serialize entire view and verify Ben's hidden five 6s are nowhere in payload
    expect(JSON.stringify(p1View)).not.toContain("[6,6,6,6,6]");

    // After a challenge, everyone sees all revealed dice
    state = mustApply(state, "p1", { type: "bid", quantity: 2, face: 6 }, rng);
    state = mustApply(state, "p2", { type: "challenge" }, rng);

    const revealView = buildPlayerView(state, "p1");
    expect(revealView.phase).toBe("reveal");
    expect(revealView.lastChallenge?.revealedDice["p2"]).toEqual([6, 6, 6, 6, 6]);
    expect(revealView.players.find((p) => p.id === "p2")?.dice).toEqual([6, 6, 6, 6, 6]);
  });
});

describe("invalid and duplicate rule commands", () => {
  it("rejects lobby capacity violations, non-host start, out-of-turn bids, premature challenges, and duplicate ready", () => {
    const rng = createScriptedRng({ nextInts: [0] });
    let state = setupLobby(["Nanci"]);

    // Cannot start with 1 player
    const tooFew = applyCommand(state, "p1", { type: "start" }, rng);
    expect(tooFew.ok).toBe(false);

    state = addPlayer(state, "p2", "Ben").ok
      ? (addPlayer(state, "p2", "Ben") as { ok: true; state: GameState }).state
      : state;
    state = (addPlayer(state, "p3", "Emi") as { ok: true; state: GameState }).state;
    state = (addPlayer(state, "p4", "Leo") as { ok: true; state: GameState }).state;

    // 5th player rejected
    const fifth = addPlayer(state, "p5", "Extra");
    expect(fifth.ok).toBe(false);
    if (!fifth.ok) {
      expect(fifth.code).toBe("ROOM_FULL");
    }

    // Non-host cannot start
    const nonHostStart = applyCommand(state, "p2", { type: "start" }, rng);
    expect(nonHostStart.ok).toBe(false);
    if (!nonHostStart.ok) {
      expect(nonHostStart.code).toBe("NOT_HOST");
    }

    state = mustApply(state, "p1", { type: "start" }, rng);

    // Cannot join after start
    const lateJoin = addPlayer(state, "p5", "Late");
    expect(lateJoin.ok).toBe(false);

    // Cannot start again
    const doubleStart = applyCommand(state, "p1", { type: "start" }, rng);
    expect(doubleStart.ok).toBe(false);

    // Cannot challenge before any bid exists
    const noBidChallenge = applyCommand(state, "p1", { type: "challenge" }, rng);
    expect(noBidChallenge.ok).toBe(false);
    if (!noBidChallenge.ok) {
      expect(noBidChallenge.code).toBe("NO_BID_TO_CHALLENGE");
    }

    // Out-of-turn player cannot bid
    const outOfTurn = applyCommand(
      state,
      "p2",
      { type: "bid", quantity: 1, face: 2 },
      rng,
    );
    expect(outOfTurn.ok).toBe(false);
    if (!outOfTurn.ok) {
      expect(outOfTurn.code).toBe("NOT_YOUR_TURN");
    }

    // Bid above total dice rejected
    const tooHigh = applyCommand(
      state,
      "p1",
      { type: "bid", quantity: 25, face: 6 },
      rng,
    );
    expect(tooHigh.ok).toBe(false);

    // Legal bid, then equal/lower bid rejected
    state = mustApply(state, "p1", { type: "bid", quantity: 3, face: 4 }, rng);
    const sameBid = applyCommand(
      state,
      "p2",
      { type: "bid", quantity: 3, face: 4 },
      rng,
    );
    expect(sameBid.ok).toBe(false);
    if (!sameBid.ok) {
      expect(sameBid.code).toBe("BID_TOO_LOW");
    }

    // Challenge -> duplicate ready rejected
    state = mustApply(state, "p2", { type: "challenge" }, rng);
    state = mustApply(state, "p1", { type: "ready" }, rng);
    const dupReady = applyCommand(state, "p1", { type: "ready" }, rng);
    expect(dupReady.ok).toBe(false);
    if (!dupReady.ok) {
      expect(dupReady.code).toBe("ALREADY_READY");
    }
  });
});
