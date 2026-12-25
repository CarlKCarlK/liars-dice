import { DurableObject } from "cloudflare:workers";
import { liarsDiceAdapter } from "../game/adapter.js";
import { chooseBotCommand } from "../game/bot.js";
import { createCryptoRng } from "../game/random.js";
import {
  getSurvivingPlayers,
  MAX_PLAYERS,
  sanitizePlayerName,
} from "../game/rules.js";
import type { Command, GameState, PlayerView } from "../game/types.js";
import {
  ROOM_TTL_MS,
  RoomManager,
  type RoomSnapshot,
} from "../room/manager.js";
import type {
  ClientSocketMessage,
  ServerSocketMessage,
} from "../room/protocol.js";

const STORAGE_KEY = "room_snapshot";

type SocketAttachment = {
  playerId: string | null;
};

export interface Env {
  GAME_ROOMS: DurableObjectNamespace<GameRoom>;
  ASSETS: Fetcher;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function sendSocketMessage(
  ws: WebSocket,
  message: ServerSocketMessage<PlayerView>,
): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // Ignore sends to already-closing sockets; webSocketClose cleans them up.
  }
}

export class GameRoom extends DurableObject<Env> {
  private room: RoomManager<GameState, Command, PlayerView> | null = null;
  private loaded = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async ensureLoaded(): Promise<
    RoomManager<GameState, Command, PlayerView> | null
  > {
    if (!this.loaded) {
      const snapshot =
        await this.ctx.storage.get<RoomSnapshot<GameState>>(STORAGE_KEY);
      if (snapshot) {
        const manager = RoomManager.fromSnapshot(snapshot, liarsDiceAdapter);
        if (manager.isExpired()) {
          await this.expireRoom();
          this.loaded = true;
          return null;
        }
        this.room = manager;
        this.syncPresenceFromSockets();
      }
      this.loaded = true;
    }

    if (this.room && this.room.isExpired()) {
      await this.expireRoom();
      return null;
    }

    return this.room;
  }

  private syncPresenceFromSockets(): void {
    if (!this.room) {
      return;
    }
    const activeIds = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as SocketAttachment | null;
      if (attachment?.playerId) {
        activeIds.add(attachment.playerId);
      }
    }
    for (const playerId of this.room.getPlayerIds()) {
      this.room.setConnected(playerId, activeIds.has(playerId));
    }
  }

  private computeNextAlarmAt(): number | null {
    if (!this.room) {
      return null;
    }
    const state = this.room.state;
    const now = Date.now();

    if (state.phase === "bidding" && state.currentPlayerId) {
      const current = state.players.find((p) => p.id === state.currentPlayerId);
      if (current?.isBot) {
        return now + 900;
      }
    }

    if (state.phase === "reveal") {
      const survivors = getSurvivingPlayers(state.players);
      const unreadyBots = survivors.filter(
        (p) => p.isBot && !state.readyPlayerIds.includes(p.id),
      );
      if (unreadyBots.length > 0) {
        const hasSurvivingHuman = survivors.some((p) => !p.isBot);
        // When humans still need to tap Ready, bots ready quickly so humans control pacing;
        // when only bots survive (human is spectating), pause briefly so the reveal is readable.
        return now + (hasSurvivingHuman ? 450 : 2600);
      }
    }

    return this.room.expiresAt;
  }

  private async persist(): Promise<void> {
    if (!this.room) {
      return;
    }
    await this.ctx.storage.put(STORAGE_KEY, this.room.toSnapshot());
    const nextAlarm = this.computeNextAlarmAt();
    if (nextAlarm !== null) {
      await this.ctx.storage.setAlarm(nextAlarm);
    }
  }

  private async expireRoom(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4004, "Room expired after 24 hours of inactivity");
      } catch {
        // Already closed.
      }
    }
    this.room = null;
    await this.ctx.storage.deleteAll();
  }

  private broadcastState(): void {
    if (!this.room) {
      return;
    }
    this.syncPresenceFromSockets();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as SocketAttachment | null;
      if (!attachment?.playerId) {
        continue;
      }
      const view = this.room.getViewForPlayer(attachment.playerId);
      sendSocketMessage(ws, {
        type: "state",
        roomId: this.room.roomId,
        view,
      });
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/create" && request.method === "POST") {
      const existing = await this.ensureLoaded();
      if (existing) {
        return jsonResponse(
          { code: "ROOM_EXISTS", error: "Room already exists." },
          409,
        );
      }

      const body = (await request.json().catch(() => null)) as {
        roomId?: unknown;
        name?: unknown;
      } | null;

      const roomId =
        typeof body?.roomId === "string" ? body.roomId.trim().toUpperCase() : "";
      const rawName = typeof body?.name === "string" ? body.name : "";
      const cleanName = sanitizePlayerName(rawName);
      if (!roomId || !cleanName) {
        return jsonResponse(
          {
            code: "INVALID_INPUT",
            error: "Please enter a valid player name (1–24 characters).",
          },
          400,
        );
      }

      const created = RoomManager.create(roomId, cleanName, liarsDiceAdapter);
      this.room = created.room;
      this.loaded = true;
      await this.persist();

      return jsonResponse(
        {
          roomId,
          playerId: created.hostId,
          token: created.token,
          name: cleanName,
        },
        201,
      );
    }

    if (url.pathname === "/info" && request.method === "GET") {
      const room = await this.ensureLoaded();
      if (!room) {
        return jsonResponse(
          { exists: false, code: "ROOM_NOT_FOUND", error: "Game room not found." },
          404,
        );
      }
      return jsonResponse({
        exists: true,
        roomId: room.roomId,
        phase: room.state.phase,
        playerCount: room.state.players.length,
        maxPlayers: MAX_PLAYERS,
      });
    }

    if (url.pathname === "/join" && request.method === "POST") {
      const room = await this.ensureLoaded();
      if (!room) {
        return jsonResponse(
          { code: "ROOM_NOT_FOUND", error: "Game room not found or expired." },
          404,
        );
      }

      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
      } | null;
      const rawName = typeof body?.name === "string" ? body.name : "";
      const joined = room.joinPlayer(rawName);
      if (!joined.ok) {
        const status =
          joined.code === "ROOM_FULL" || joined.code === "GAME_ALREADY_STARTED"
            ? 409
            : 400;
        return jsonResponse({ code: joined.code, error: joined.error }, status);
      }

      const player = room.state.players.find((p) => p.id === joined.playerId);
      await this.persist();
      this.broadcastState();

      return jsonResponse({
        roomId: joined.roomId,
        playerId: joined.playerId,
        token: joined.token,
        name: player?.name ?? rawName.trim(),
      });
    }

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return jsonResponse(
          { code: "UPGRADE_REQUIRED", error: "Expected WebSocket upgrade." },
          426,
        );
      }

      const room = await this.ensureLoaded();
      if (!room) {
        return jsonResponse(
          { code: "ROOM_NOT_FOUND", error: "Game room not found or expired." },
          404,
        );
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      this.ctx.acceptWebSocket(server);
      const initialAttachment: SocketAttachment = { playerId: null };
      server.serializeAttachment(initialAttachment);

      return new Response(null, { status: 101, webSocket: client });
    }

    return jsonResponse({ code: "NOT_FOUND", error: "Not found." }, 404);
  }

  override async webSocketMessage(
    ws: WebSocket,
    rawMessage: string | ArrayBuffer,
  ): Promise<void> {
    const room = await this.ensureLoaded();
    if (!room) {
      sendSocketMessage(ws, {
        type: "error",
        code: "ROOM_EXPIRED",
        error: "This game room has expired.",
      });
      ws.close(4004, "Room expired");
      return;
    }

    if (typeof rawMessage !== "string") {
      sendSocketMessage(ws, {
        type: "error",
        code: "INVALID_MESSAGE",
        error: "Messages must be JSON text.",
      });
      return;
    }

    let parsed: ClientSocketMessage<Command>;
    try {
      parsed = JSON.parse(rawMessage) as ClientSocketMessage<Command>;
    } catch {
      sendSocketMessage(ws, {
        type: "error",
        code: "INVALID_JSON",
        error: "Could not parse message.",
      });
      return;
    }

    if (!parsed || typeof parsed !== "object") {
      sendSocketMessage(ws, {
        type: "error",
        code: "INVALID_MESSAGE",
        error: "Invalid message payload.",
      });
      return;
    }

    if (parsed.type === "ping") {
      sendSocketMessage(ws, { type: "pong" });
      return;
    }

    if (parsed.type === "auth") {
      const { playerId, token } = parsed;
      if (
        typeof playerId !== "string" ||
        typeof token !== "string" ||
        !room.authenticate(playerId, token)
      ) {
        sendSocketMessage(ws, {
          type: "error",
          code: "UNAUTHORIZED",
          error: "Invalid player reconnection token.",
        });
        ws.close(4001, "Unauthorized");
        return;
      }

      // Close any older sockets belonging to the same player so reconnects are clean.
      for (const other of this.ctx.getWebSockets()) {
        if (other === ws) {
          continue;
        }
        const otherAttachment =
          other.deserializeAttachment() as SocketAttachment | null;
        if (otherAttachment?.playerId === playerId) {
          try {
            other.serializeAttachment({ playerId: null } satisfies SocketAttachment);
            other.close(4009, "Reconnected from another session");
          } catch {
            // Ignore already-closed sockets.
          }
        }
      }

      ws.serializeAttachment({ playerId } satisfies SocketAttachment);
      room.setConnected(playerId, true);
      await this.persist();
      this.broadcastState();
      return;
    }

    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (!attachment?.playerId) {
      sendSocketMessage(ws, {
        type: "error",
        code: "UNAUTHENTICATED",
        error: "Authenticate before sending commands.",
      });
      return;
    }

    if (parsed.type === "command") {
      const options: { commandId?: string; expectedRevision?: number } = {};
      if (typeof parsed.commandId === "string" && parsed.commandId.length > 0) {
        options.commandId = parsed.commandId;
      }
      if (typeof parsed.expectedRevision === "number") {
        options.expectedRevision = parsed.expectedRevision;
      }

      const result = room.handleCommand(
        attachment.playerId,
        parsed.command,
        options,
      );
      if (!result.ok) {
        const errPayload: ServerSocketMessage<PlayerView> =
          options.commandId !== undefined
            ? {
                type: "error",
                code: result.code,
                error: result.error,
                commandId: options.commandId,
              }
            : {
                type: "error",
                code: result.code,
                error: result.error,
              };
        sendSocketMessage(ws, errPayload);
        // Also resend authoritative state so any stale client snaps back in sync.
        sendSocketMessage(ws, {
          type: "state",
          roomId: room.roomId,
          view: room.getViewForPlayer(attachment.playerId),
        });
        return;
      }

      await this.persist();
      this.broadcastState();
      return;
    }

    sendSocketMessage(ws, {
      type: "error",
      code: "UNKNOWN_MESSAGE_TYPE",
      error: "Unsupported message type.",
    });
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    const attachment = ws.deserializeAttachment() as SocketAttachment | null;
    if (attachment?.playerId) {
      ws.serializeAttachment({ playerId: null } satisfies SocketAttachment);
      const room = await this.ensureLoaded();
      if (room) {
        this.broadcastState();
      }
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  override async alarm(): Promise<void> {
    const room = await this.ensureLoaded();
    if (!room) {
      return;
    }

    const now = Date.now();
    if (now >= room.lastActivityAt + ROOM_TTL_MS) {
      await this.expireRoom();
      return;
    }

    const state = room.state;
    const rng = createCryptoRng();

    if (state.phase === "bidding" && state.currentPlayerId) {
      const current = state.players.find((p) => p.id === state.currentPlayerId);
      if (current?.isBot) {
        const botCommand = chooseBotCommand(state, current.id, rng);
        if (botCommand) {
          const result = room.handleInternalCommand(current.id, botCommand);
          if (result.ok) {
            await this.persist();
            this.broadcastState();
            return;
          }
        }
      }
    }

    if (state.phase === "reveal") {
      const survivors = getSurvivingPlayers(state.players);
      const unreadyBots = survivors.filter(
        (p) => p.isBot && !state.readyPlayerIds.includes(p.id),
      );
      if (unreadyBots.length > 0) {
        let changed = false;
        for (const bot of unreadyBots) {
          if (room.state.phase !== "reveal") {
            break;
          }
          const result = room.handleInternalCommand(bot.id, { type: "ready" });
          if (result.ok) {
            changed = true;
          }
        }
        if (changed) {
          await this.persist();
          this.broadcastState();
          return;
        }
      }
    }

    const nextAlarm = this.computeNextAlarmAt();
    if (nextAlarm !== null) {
      await this.ctx.storage.setAlarm(nextAlarm);
    }
  }
}
