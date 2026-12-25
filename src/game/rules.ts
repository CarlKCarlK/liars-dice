import type { Rng } from "./random.js";
import type {
  Bid,
  ChallengeResult,
  Command,
  Die,
  GameState,
  Player,
  PlayerId,
  PlayerView,
  PublicPlayer,
  RuleResult,
} from "./types.js";

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const STARTING_DICE = 5;
export const MAX_NAME_LENGTH = 24;

const BOT_NAMES = ["Bot Ada", "Bot Gus", "Bot Moe", "Bot Dot"] as const;

export function isValidDie(value: unknown): value is Die {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 6
  );
}

export function totalDiceInPlay(players: readonly Player[]): number {
  let total = 0;
  for (const player of players) {
    total += player.dice.length;
  }
  return total;
}

export function getSurvivingPlayers(players: readonly Player[]): Player[] {
  return players.filter((player) => player.dice.length > 0);
}

export function isHigherBid(
  candidate: { quantity: number; face: Die },
  current: Bid | null,
): boolean {
  if (!Number.isInteger(candidate.quantity) || candidate.quantity < 1) {
    return false;
  }
  if (!isValidDie(candidate.face)) {
    return false;
  }
  if (current === null) {
    return true;
  }
  if (candidate.quantity > current.quantity) {
    return true;
  }
  return candidate.quantity === current.quantity && candidate.face > current.face;
}

export function getMinimumNextBid(
  current: Bid | null,
  totalDice: number,
): { quantity: number; face: Die } | null {
  if (totalDice < 1) {
    return null;
  }
  if (current === null) {
    return { quantity: 1, face: 1 };
  }
  if (current.face < 6) {
    return { quantity: current.quantity, face: (current.face + 1) as Die };
  }
  if (current.quantity < totalDice) {
    return { quantity: current.quantity + 1, face: 1 };
  }
  return null;
}

/**
 * Counts dice matching the bid face across all players.
 * 1s are NOT wild in this version.
 */
export function countMatchingDice(players: readonly Player[], face: Die): number {
  let count = 0;
  for (const player of players) {
    for (const die of player.dice) {
      if (die === face) {
        count += 1;
      }
    }
  }
  return count;
}

export function getNextSurvivingPlayerId(
  players: readonly Player[],
  fromPlayerId: PlayerId,
): PlayerId | null {
  const startIndex = players.findIndex((p) => p.id === fromPlayerId);
  if (startIndex === -1 || players.length === 0) {
    return null;
  }
  for (let offset = 1; offset <= players.length; offset += 1) {
    const candidate = players[(startIndex + offset) % players.length]!;
    if (candidate.dice.length > 0) {
      return candidate.id;
    }
  }
  return null;
}

export function sanitizePlayerName(rawName: string): string | null {
  const trimmed = rawName.trim().replace(/\s+/g, " ");
  if (trimmed.length === 0 || trimmed.length > MAX_NAME_LENGTH) {
    return null;
  }
  return trimmed;
}

export function createInitialGameState(
  hostId: PlayerId,
  rawHostName: string,
): GameState {
  const name = sanitizePlayerName(rawHostName) ?? "Host";
  return {
    hostId,
    players: [
      {
        id: hostId,
        name,
        dice: [],
      },
    ],
    phase: "lobby",
    round: 0,
    currentPlayerId: null,
    currentBid: null,
    winnerId: null,
    revision: 1,
    readyPlayerIds: [],
    lastChallenge: null,
  };
}

export function addPlayer(
  state: GameState,
  playerId: PlayerId,
  rawName: string,
): RuleResult {
  if (state.phase !== "lobby") {
    return {
      ok: false,
      code: "GAME_ALREADY_STARTED",
      error: "Cannot join after the game has started.",
    };
  }
  if (state.players.length >= MAX_PLAYERS) {
    return {
      ok: false,
      code: "ROOM_FULL",
      error: `This game already has the maximum of ${MAX_PLAYERS} players.`,
    };
  }
  if (state.players.some((p) => p.id === playerId)) {
    return {
      ok: false,
      code: "DUPLICATE_PLAYER",
      error: "Player is already in the game.",
    };
  }
  const name = sanitizePlayerName(rawName);
  if (!name) {
    return {
      ok: false,
      code: "INVALID_NAME",
      error: `Name must be between 1 and ${MAX_NAME_LENGTH} characters.`,
    };
  }

  return {
    ok: true,
    state: {
      ...state,
      players: [...state.players, { id: playerId, name, dice: [] }],
      revision: state.revision + 1,
    },
  };
}

function startFreshGame(state: GameState, rng: Rng): GameState {
  const players: Player[] = state.players.map((player) => ({
    ...player,
    dice: rng.rollDice(STARTING_DICE),
  }));
  const starterIndex = rng.nextInt(players.length);
  const starter = players[starterIndex]!;

  return {
    ...state,
    players,
    phase: "bidding",
    round: 1,
    currentPlayerId: starter.id,
    currentBid: null,
    winnerId: null,
    readyPlayerIds: [],
    lastChallenge: null,
    revision: state.revision + 1,
  };
}

function startNextRound(state: GameState, starterId: PlayerId, rng: Rng): GameState {
  const players: Player[] = state.players.map((player) => ({
    ...player,
    dice: player.dice.length > 0 ? rng.rollDice(player.dice.length) : [],
  }));

  return {
    ...state,
    players,
    phase: "bidding",
    round: state.round + 1,
    currentPlayerId: starterId,
    currentBid: null,
    readyPlayerIds: [],
    lastChallenge: null,
    revision: state.revision + 1,
  };
}

export function applyCommand(
  state: GameState,
  playerId: PlayerId,
  command: Command,
  rng: Rng,
): RuleResult {
  const actor = state.players.find((p) => p.id === playerId);
  if (!actor) {
    return {
      ok: false,
      code: "UNKNOWN_PLAYER",
      error: "Player is not part of this game.",
    };
  }

  switch (command.type) {
    case "start": {
      if (state.phase !== "lobby") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Game has already started.",
        };
      }
      if (playerId !== state.hostId) {
        return {
          ok: false,
          code: "NOT_HOST",
          error: "Only the host can start the game.",
        };
      }
      if (state.players.length < MIN_PLAYERS || state.players.length > MAX_PLAYERS) {
        return {
          ok: false,
          code: "INVALID_PLAYER_COUNT",
          error: `Need between ${MIN_PLAYERS} and ${MAX_PLAYERS} players to start.`,
        };
      }
      return { ok: true, state: startFreshGame(state, rng) };
    }

    case "bid": {
      if (state.phase !== "bidding") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "You can only bid during the bidding phase.",
        };
      }
      if (state.currentPlayerId !== playerId) {
        return {
          ok: false,
          code: "NOT_YOUR_TURN",
          error: "It is not your turn.",
        };
      }
      if (actor.dice.length === 0) {
        return {
          ok: false,
          code: "ELIMINATED",
          error: "Eliminated players cannot bid.",
        };
      }
      const totalDice = totalDiceInPlay(state.players);
      if (
        !Number.isInteger(command.quantity) ||
        command.quantity < 1 ||
        command.quantity > totalDice ||
        !isValidDie(command.face)
      ) {
        return {
          ok: false,
          code: "INVALID_BID",
          error: `Bid quantity must be between 1 and ${totalDice}, with a face from 1 to 6.`,
        };
      }
      if (!isHigherBid({ quantity: command.quantity, face: command.face }, state.currentBid)) {
        return {
          ok: false,
          code: "BID_TOO_LOW",
          error: "Your bid must be higher than the current bid.",
        };
      }

      const nextPlayerId = getNextSurvivingPlayerId(state.players, playerId);
      return {
        ok: true,
        state: {
          ...state,
          currentBid: {
            playerId,
            quantity: command.quantity,
            face: command.face,
          },
          currentPlayerId: nextPlayerId,
          revision: state.revision + 1,
        },
      };
    }

    case "challenge": {
      if (state.phase !== "bidding") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "You can only challenge during the bidding phase.",
        };
      }
      if (state.currentPlayerId !== playerId) {
        return {
          ok: false,
          code: "NOT_YOUR_TURN",
          error: "It is not your turn.",
        };
      }
      if (state.currentBid === null) {
        return {
          ok: false,
          code: "NO_BID_TO_CHALLENGE",
          error: "There is no previous bid to challenge.",
        };
      }

      const revealedDice: Record<PlayerId, Die[]> = {};
      for (const player of state.players) {
        revealedDice[player.id] = [...player.dice];
      }

      const bid = state.currentBid;
      const actualCount = countMatchingDice(state.players, bid.face);
      const bidWasCorrect = actualCount >= bid.quantity;
      const loserId = bidWasCorrect ? playerId : bid.playerId;

      const updatedPlayers: Player[] = state.players.map((player) =>
        player.id === loserId
          ? { ...player, dice: player.dice.slice(0, Math.max(0, player.dice.length - 1)) }
          : { ...player, dice: [...player.dice] },
      );

      const loserAfter = updatedPlayers.find((p) => p.id === loserId)!;
      const eliminated = loserAfter.dice.length === 0;
      const survivors = getSurvivingPlayers(updatedPlayers);

      if (survivors.length === 1) {
        const winner = survivors[0]!;
        const lastChallenge: ChallengeResult = {
          challengerId: playerId,
          bidderId: bid.playerId,
          bid,
          actualCount,
          bidWasCorrect,
          loserId,
          eliminated,
          nextStarterId: null,
          revealedDice,
        };
        return {
          ok: true,
          state: {
            ...state,
            players: updatedPlayers,
            phase: "finished",
            currentPlayerId: null,
            winnerId: winner.id,
            readyPlayerIds: [],
            lastChallenge,
            revision: state.revision + 1,
          },
        };
      }

      const nextStarterId = eliminated
        ? getNextSurvivingPlayerId(updatedPlayers, loserId)
        : loserId;

      const lastChallenge: ChallengeResult = {
        challengerId: playerId,
        bidderId: bid.playerId,
        bid,
        actualCount,
        bidWasCorrect,
        loserId,
        eliminated,
        nextStarterId,
        revealedDice,
      };

      return {
        ok: true,
        state: {
          ...state,
          players: updatedPlayers,
          phase: "reveal",
          currentPlayerId: null,
          readyPlayerIds: [],
          lastChallenge,
          revision: state.revision + 1,
        },
      };
    }

    case "ready": {
      if (state.phase !== "reveal") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Players can only ready up after a challenge reveal.",
        };
      }
      if (actor.dice.length === 0) {
        return {
          ok: false,
          code: "SPECTATOR_CANNOT_READY",
          error: "Eliminated players are spectators and do not need to ready up.",
        };
      }
      if (state.readyPlayerIds.includes(playerId)) {
        return {
          ok: false,
          code: "ALREADY_READY",
          error: "You have already indicated readiness.",
        };
      }

      const readyPlayerIds = [...state.readyPlayerIds, playerId];
      const survivors = getSurvivingPlayers(state.players);
      const allReady = survivors.every((p) => readyPlayerIds.includes(p.id));

      if (allReady) {
        const nextStarterId =
          state.lastChallenge?.nextStarterId ?? survivors[0]!.id;
        return {
          ok: true,
          state: startNextRound(state, nextStarterId, rng),
        };
      }

      return {
        ok: true,
        state: {
          ...state,
          readyPlayerIds,
          revision: state.revision + 1,
        },
      };
    }

    case "rematch": {
      if (state.phase !== "finished") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Rematch is only available after a game has finished.",
        };
      }
      if (state.players.length < MIN_PLAYERS) {
        return {
          ok: false,
          code: "INVALID_PLAYER_COUNT",
          error: `Need at least ${MIN_PLAYERS} players for a rematch.`,
        };
      }
      return { ok: true, state: startFreshGame(state, rng) };
    }

    case "restart": {
      if (state.phase === "lobby") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Game has not started yet.",
        };
      }
      if (state.players.length < MIN_PLAYERS) {
        return {
          ok: false,
          code: "INVALID_PLAYER_COUNT",
          error: `Need at least ${MIN_PLAYERS} players to restart.`,
        };
      }
      return { ok: true, state: startFreshGame(state, rng) };
    }

    case "add_bot": {
      if (state.phase !== "lobby") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Computer players can only be added in the lobby.",
        };
      }
      if (playerId !== state.hostId) {
        return {
          ok: false,
          code: "NOT_HOST",
          error: "Only the host can add computer players.",
        };
      }
      if (state.players.length >= MAX_PLAYERS) {
        return {
          ok: false,
          code: "ROOM_FULL",
          error: `This game already has the maximum of ${MAX_PLAYERS} players.`,
        };
      }

      const usedNames = new Set(state.players.map((p) => p.name));
      const botName =
        BOT_NAMES.find((name) => !usedNames.has(name)) ??
        `Bot ${state.players.length + 1}`;
      const botId = `bot_${rng.randomToken(8)}`;

      return {
        ok: true,
        state: {
          ...state,
          players: [
            ...state.players,
            { id: botId, name: botName, dice: [], isBot: true },
          ],
          revision: state.revision + 1,
        },
      };
    }

    case "remove_bot": {
      if (state.phase !== "lobby") {
        return {
          ok: false,
          code: "INVALID_PHASE",
          error: "Computer players can only be removed in the lobby.",
        };
      }
      if (playerId !== state.hostId) {
        return {
          ok: false,
          code: "NOT_HOST",
          error: "Only the host can remove computer players.",
        };
      }
      const target = state.players.find((p) => p.id === command.playerId);
      if (!target || !target.isBot) {
        return {
          ok: false,
          code: "NOT_A_BOT",
          error: "Only computer players can be removed.",
        };
      }
      return {
        ok: true,
        state: {
          ...state,
          players: state.players.filter((p) => p.id !== command.playerId),
          revision: state.revision + 1,
        },
      };
    }

    default: {
      const _exhaustive: never = command;
      return {
        ok: false,
        code: "UNKNOWN_COMMAND",
        error: `Unsupported command: ${String(_exhaustive)}`,
      };
    }
  }
}

export function buildPlayerView(
  state: GameState,
  viewerId: PlayerId,
  connectedPlayerIds: ReadonlySet<PlayerId> = new Set(),
): PlayerView {
  const showAllDice = state.phase === "reveal" || state.phase === "finished";

  const players: PublicPlayer[] = state.players.map((player) => {
    const isSelf = player.id === viewerId;
    let visibleDice: Die[] | null = null;

    if (showAllDice && state.lastChallenge) {
      const revealed = state.lastChallenge.revealedDice[player.id];
      visibleDice = revealed ? [...revealed] : [];
    } else if (isSelf) {
      visibleDice = [...player.dice];
    }

    return {
      id: player.id,
      name: player.name,
      diceCount: player.dice.length,
      dice: visibleDice,
      eliminated: state.phase !== "lobby" && player.dice.length === 0,
      connected: Boolean(player.isBot) || connectedPlayerIds.has(player.id),
      ready: state.readyPlayerIds.includes(player.id),
      isBot: Boolean(player.isBot),
    };
  });

  return {
    viewerId,
    hostId: state.hostId,
    players,
    phase: state.phase,
    round: state.round,
    currentPlayerId: state.currentPlayerId,
    currentBid: state.currentBid ? { ...state.currentBid } : null,
    winnerId: state.winnerId,
    revision: state.revision,
    totalDice: totalDiceInPlay(state.players),
    lastChallenge: showAllDice && state.lastChallenge ? state.lastChallenge : null,
  };
}
