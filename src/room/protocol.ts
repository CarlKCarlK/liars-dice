import type { Rng } from "../game/random.js";

export type RoomPlayerAuth = {
  id: string;
  token: string;
};

export interface GameAdapter<TState, TCommand, TView> {
  readonly gameId: string;
  createInitialState(hostId: string, hostName: string): TState;
  addPlayer(
    state: TState,
    playerId: string,
    playerName: string,
  ): { ok: true; state: TState } | { ok: false; code: string; error: string };
  applyCommand(
    state: TState,
    playerId: string,
    command: TCommand,
    rng: Rng,
  ): { ok: true; state: TState } | { ok: false; code: string; error: string };
  buildView(
    state: TState,
    viewerId: string,
    connectedPlayerIds: ReadonlySet<string>,
  ): TView;
  getRevision(state: TState): number;
  getPlayerIds(state: TState): string[];
  validateCommand(raw: unknown): TCommand | null;
}

export type ClientSocketMessage<TCommand> =
  | {
      type: "auth";
      playerId: string;
      token: string;
    }
  | {
      type: "command";
      command: TCommand;
      commandId?: string;
      expectedRevision?: number;
    }
  | {
      type: "ping";
    };

export type ServerSocketMessage<TView> =
  | {
      type: "state";
      roomId: string;
      view: TView;
    }
  | {
      type: "error";
      code: string;
      error: string;
      commandId?: string;
    }
  | {
      type: "pong";
    };

export type RoomCredentials = {
  roomId: string;
  playerId: string;
  token: string;
  name: string;
};
