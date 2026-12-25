import { createCryptoRng, type Rng } from "../game/random.js";
import type { GameAdapter } from "./protocol.js";

export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED_COMMAND_IDS = 128;

export type RoomSnapshot<TState> = {
  roomId: string;
  gameId: string;
  createdAt: number;
  lastActivityAt: number;
  state: TState;
  playerTokens: Record<string, string>;
  recentCommandIds: Record<string, string[]>;
};

export type JoinRoomResult =
  | {
      ok: true;
      roomId: string;
      playerId: string;
      token: string;
    }
  | {
      ok: false;
      code: string;
      error: string;
    };

export type CommandExecutionResult =
  | { ok: true; changed: boolean }
  | { ok: false; code: string; error: string };

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Reusable game-agnostic multiplayer room manager.
 * Handles room lifecycle, unguessable player reconnection tokens,
 * command deduplication, revision checks, presence, and 24-hour inactivity expiry.
 */
export class RoomManager<TState, TCommand, TView> {
  private snapshot: RoomSnapshot<TState>;
  private readonly adapter: GameAdapter<TState, TCommand, TView>;
  private readonly rng: Rng;
  private readonly nowFn: () => number;
  private readonly connectedPlayers = new Set<string>();

  private constructor(
    snapshot: RoomSnapshot<TState>,
    adapter: GameAdapter<TState, TCommand, TView>,
    rng: Rng,
    nowFn: () => number,
  ) {
    this.snapshot = snapshot;
    this.adapter = adapter;
    this.rng = rng;
    this.nowFn = nowFn;
  }

  static create<TState, TCommand, TView>(
    roomId: string,
    hostName: string,
    adapter: GameAdapter<TState, TCommand, TView>,
    options: { rng?: Rng; now?: () => number } = {},
  ): {
    room: RoomManager<TState, TCommand, TView>;
    hostId: string;
    token: string;
  } {
    const rng = options.rng ?? createCryptoRng();
    const nowFn = options.now ?? (() => Date.now());
    const now = nowFn();
    const hostId = `p_${rng.randomToken(12)}`;
    const token = rng.randomToken(32);
    const state = adapter.createInitialState(hostId, hostName);

    const snapshot: RoomSnapshot<TState> = {
      roomId,
      gameId: adapter.gameId,
      createdAt: now,
      lastActivityAt: now,
      state,
      playerTokens: { [hostId]: token },
      recentCommandIds: { [hostId]: [] },
    };

    const room = new RoomManager(snapshot, adapter, rng, nowFn);
    return { room, hostId, token };
  }

  static fromSnapshot<TState, TCommand, TView>(
    snapshot: RoomSnapshot<TState>,
    adapter: GameAdapter<TState, TCommand, TView>,
    options: { rng?: Rng; now?: () => number } = {},
  ): RoomManager<TState, TCommand, TView> {
    const rng = options.rng ?? createCryptoRng();
    const nowFn = options.now ?? (() => Date.now());
    return new RoomManager(snapshot, adapter, rng, nowFn);
  }

  get roomId(): string {
    return this.snapshot.roomId;
  }

  get state(): TState {
    return this.snapshot.state;
  }

  get lastActivityAt(): number {
    return this.snapshot.lastActivityAt;
  }

  get expiresAt(): number {
    return this.snapshot.lastActivityAt + ROOM_TTL_MS;
  }

  isExpired(now: number = this.nowFn()): boolean {
    return now >= this.snapshot.lastActivityAt + ROOM_TTL_MS;
  }

  touch(now: number = this.nowFn()): void {
    this.snapshot.lastActivityAt = now;
  }

  toSnapshot(): RoomSnapshot<TState> {
    return this.snapshot;
  }

  getPlayerIds(): string[] {
    return this.adapter.getPlayerIds(this.snapshot.state);
  }

  joinPlayer(rawName: string): JoinRoomResult {
    if (this.isExpired()) {
      return {
        ok: false,
        code: "ROOM_EXPIRED",
        error: "This room has expired.",
      };
    }

    const playerId = `p_${this.rng.randomToken(12)}`;
    const result = this.adapter.addPlayer(this.snapshot.state, playerId, rawName);
    if (!result.ok) {
      return result;
    }

    const token = this.rng.randomToken(32);
    this.snapshot.state = result.state;
    this.snapshot.playerTokens[playerId] = token;
    this.snapshot.recentCommandIds[playerId] = [];
    this.touch();

    return {
      ok: true,
      roomId: this.snapshot.roomId,
      playerId,
      token,
    };
  }

  authenticate(playerId: string, token: string): boolean {
    if (this.isExpired()) {
      return false;
    }
    const stored = this.snapshot.playerTokens[playerId];
    if (!stored || typeof token !== "string") {
      return false;
    }
    return constantTimeEquals(stored, token);
  }

  setConnected(playerId: string, connected: boolean): void {
    if (connected) {
      this.connectedPlayers.add(playerId);
      this.touch();
    } else {
      this.connectedPlayers.delete(playerId);
    }
  }

  isConnected(playerId: string): boolean {
    return this.connectedPlayers.has(playerId);
  }

  handleCommand(
    playerId: string,
    rawCommand: unknown,
    options: { commandId?: string; expectedRevision?: number } = {},
  ): CommandExecutionResult {
    if (this.isExpired()) {
      return {
        ok: false,
        code: "ROOM_EXPIRED",
        error: "This room has expired.",
      };
    }

    if (!this.snapshot.playerTokens[playerId]) {
      return {
        ok: false,
        code: "UNAUTHORIZED",
        error: "Unknown player.",
      };
    }

    if (options.commandId) {
      const seen = this.snapshot.recentCommandIds[playerId] ?? [];
      if (seen.includes(options.commandId)) {
        return {
          ok: false,
          code: "DUPLICATE_COMMAND",
          error: "Duplicate command ignored.",
        };
      }
    }

    if (
      options.expectedRevision !== undefined &&
      options.expectedRevision !== this.adapter.getRevision(this.snapshot.state)
    ) {
      return {
        ok: false,
        code: "STALE_STATE",
        error: "Game state changed before your action was processed.",
      };
    }

    const command = this.adapter.validateCommand(rawCommand);
    if (!command) {
      return {
        ok: false,
        code: "INVALID_COMMAND",
        error: "Malformed command.",
      };
    }

    const result = this.adapter.applyCommand(
      this.snapshot.state,
      playerId,
      command,
      this.rng,
    );
    if (!result.ok) {
      return result;
    }

    this.snapshot.state = result.state;
    if (options.commandId) {
      const seen = this.snapshot.recentCommandIds[playerId] ?? [];
      seen.push(options.commandId);
      if (seen.length > MAX_TRACKED_COMMAND_IDS) {
        seen.splice(0, seen.length - MAX_TRACKED_COMMAND_IDS);
      }
      this.snapshot.recentCommandIds[playerId] = seen;
    }

    this.touch();
    return { ok: true, changed: true };
  }

  /**
   * Executes a trusted server-side command (such as a computer player's turn)
   * without issuing an external reconnection token for that actor.
   */
  handleInternalCommand(
    actorId: string,
    command: TCommand,
  ): CommandExecutionResult {
    if (this.isExpired()) {
      return {
        ok: false,
        code: "ROOM_EXPIRED",
        error: "This room has expired.",
      };
    }

    const result = this.adapter.applyCommand(
      this.snapshot.state,
      actorId,
      command,
      this.rng,
    );
    if (!result.ok) {
      return result;
    }

    this.snapshot.state = result.state;
    this.touch();
    return { ok: true, changed: true };
  }

  getViewForPlayer(viewerId: string): TView {
    return this.adapter.buildView(
      this.snapshot.state,
      viewerId,
      this.connectedPlayers,
    );
  }
}
