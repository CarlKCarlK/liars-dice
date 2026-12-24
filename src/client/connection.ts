import type {
  ClientSocketMessage,
  RoomCredentials,
  ServerSocketMessage,
} from "../room/protocol.js";

const SESSION_PREFIX = "liars-dice:session:";
const LAST_NAME_KEY = "liars-dice:last-name";
const PRODUCTION_WORKER_ORIGIN = "https://liars-dice.kadie-sites.workers.dev";

export function getApiOrigin(): string {
  if (window.location.hostname === "carlkcarlk.github.io") {
    return PRODUCTION_WORKER_ORIGIN;
  }
  return window.location.origin;
}

function getWebSocketOrigin(): string {
  const apiUrl = new URL(getApiOrigin());
  apiUrl.protocol = apiUrl.protocol === "https:" ? "wss:" : "ws:";
  return apiUrl.origin;
}

export type ConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed";

export type RoomInfo = {
  exists: boolean;
  roomId: string;
  phase: string;
  playerCount: number;
  maxPlayers: number;
};

export function saveCredentials(creds: RoomCredentials): void {
  const key = `${SESSION_PREFIX}${creds.roomId}`;
  const serialized = JSON.stringify(creds);
  try {
    sessionStorage.setItem(key, serialized);
  } catch {
    // Ignore storage restrictions.
  }
  try {
    localStorage.setItem(key, serialized);
    localStorage.setItem(LAST_NAME_KEY, creds.name);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function parseCredentials(raw: string | null): RoomCredentials | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<RoomCredentials>;
    if (
      typeof parsed.roomId === "string" &&
      typeof parsed.playerId === "string" &&
      typeof parsed.token === "string" &&
      typeof parsed.name === "string"
    ) {
      return parsed as RoomCredentials;
    }
  } catch {
    // Ignore malformed storage entries.
  }
  return null;
}

export function loadCredentials(
  roomId: string,
  options: { skipDeviceFallback?: boolean } = {},
): RoomCredentials | null {
  const key = `${SESSION_PREFIX}${roomId}`;
  try {
    const tabCreds = parseCredentials(sessionStorage.getItem(key));
    if (tabCreds) {
      return tabCreds;
    }
  } catch {
    // Ignore.
  }
  if (options.skipDeviceFallback) {
    return null;
  }
  try {
    return parseCredentials(localStorage.getItem(key));
  } catch {
    return null;
  }
}

export function clearCredentials(roomId: string): void {
  const key = `${SESSION_PREFIX}${roomId}`;
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

export function loadLastPlayerName(): string {
  try {
    return localStorage.getItem(LAST_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveLastPlayerName(name: string): void {
  try {
    localStorage.setItem(LAST_NAME_KEY, name);
  } catch {
    // Ignore.
  }
}

function createCommandId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createRoom(name: string): Promise<RoomCredentials> {
  const res = await fetch(`${getApiOrigin()}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = (await res.json()) as Partial<RoomCredentials> & {
    error?: string;
  };
  if (!res.ok || !data.roomId || !data.playerId || !data.token) {
    throw new Error(data.error ?? "Could not create game room.");
  }
  const creds: RoomCredentials = {
    roomId: data.roomId,
    playerId: data.playerId,
    token: data.token,
    name: data.name ?? name.trim(),
  };
  saveCredentials(creds);
  return creds;
}

export async function joinRoom(
  roomId: string,
  name: string,
): Promise<RoomCredentials> {
  const code = roomId.trim().toUpperCase();
  const res = await fetch(
    `${getApiOrigin()}/api/rooms/${encodeURIComponent(code)}/join`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    },
  );
  const data = (await res.json()) as Partial<RoomCredentials> & {
    error?: string;
  };
  if (!res.ok || !data.roomId || !data.playerId || !data.token) {
    throw new Error(data.error ?? "Could not join game room.");
  }
  const creds: RoomCredentials = {
    roomId: data.roomId,
    playerId: data.playerId,
    token: data.token,
    name: data.name ?? name.trim(),
  };
  saveCredentials(creds);
  return creds;
}

export async function fetchRoomInfo(roomId: string): Promise<RoomInfo | null> {
  const code = roomId.trim().toUpperCase();
  const res = await fetch(
    `${getApiOrigin()}/api/rooms/${encodeURIComponent(code)}`,
    {
      method: "GET",
      cache: "no-store",
    },
  );
  if (!res.ok) {
    return null;
  }
  return (await res.json()) as RoomInfo;
}

export type RoomConnectionCallbacks<TView> = {
  onState: (roomId: string, view: TView) => void;
  onError: (code: string, message: string) => void;
  onStatusChange: (status: ConnectionStatus) => void;
  onFatalClose: (code: number, reason: string) => void;
};

/**
 * Reusable WebSocket client with automatic reconnection after phone screen lock
 * or network interruptions, token auth on open, and keep-alive pings.
 */
export class RoomConnection<TCommand, TView> {
  private readonly creds: RoomCredentials;
  private readonly callbacks: RoomConnectionCallbacks<TView>;
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private retryDelayMs = 500;
  private closedByClient = false;
  private status: ConnectionStatus = "idle";

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === "visible" && !this.closedByClient) {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        this.retryDelayMs = 500;
        this.connectNow();
      } else {
        this.sendPing();
      }
    }
  };

  private readonly handleOnline = (): void => {
    if (!this.closedByClient) {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        this.retryDelayMs = 500;
        this.connectNow();
      }
    }
  };

  constructor(
    creds: RoomCredentials,
    callbacks: RoomConnectionCallbacks<TView>,
  ) {
    this.creds = creds;
    this.callbacks = callbacks;
  }

  start(): void {
    this.closedByClient = false;
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("online", this.handleOnline);
    this.connectNow();
  }

  disconnect(): void {
    this.closedByClient = true;
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    window.removeEventListener("online", this.handleOnline);
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.close(1000, "Client left");
      } catch {
        // Ignore.
      }
      this.socket = null;
    }
    this.setStatus("closed");
  }

  sendCommand(command: TCommand, expectedRevision?: number): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.callbacks.onError(
        "OFFLINE",
        "Reconnecting to game… please try again in a moment.",
      );
      return false;
    }

    const payload: ClientSocketMessage<TCommand> =
      expectedRevision !== undefined
        ? {
            type: "command",
            command,
            commandId: createCommandId(),
            expectedRevision,
          }
        : {
            type: "command",
            command,
            commandId: createCommandId(),
          };

    this.socket.send(JSON.stringify(payload));
    return true;
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status !== next) {
      this.status = next;
      this.callbacks.onStatusChange(next);
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendPing(): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      const msg: ClientSocketMessage<TCommand> = { type: "ping" };
      try {
        this.socket.send(JSON.stringify(msg));
      } catch {
        // Reconnect triggered on close.
      }
    }
  }

  private connectNow(): void {
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onclose = null;
        this.socket.onerror = null;
        this.socket.close();
      } catch {
        // Ignore.
      }
      this.socket = null;
    }

    this.setStatus(this.status === "idle" ? "connecting" : "reconnecting");

    const wsUrl = `${getWebSocketOrigin()}/api/rooms/${encodeURIComponent(this.creds.roomId)}/ws`;

    const ws = new WebSocket(wsUrl);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) {
        return;
      }
      this.retryDelayMs = 500;
      const authMessage: ClientSocketMessage<TCommand> = {
        type: "auth",
        playerId: this.creds.playerId,
        token: this.creds.token,
      };
      ws.send(JSON.stringify(authMessage));
      this.setStatus("connected");
      this.pingTimer = window.setInterval(() => this.sendPing(), 25_000);
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      let message: ServerSocketMessage<TView>;
      try {
        message = JSON.parse(event.data) as ServerSocketMessage<TView>;
      } catch {
        return;
      }

      if (message.type === "state") {
        this.callbacks.onState(message.roomId, message.view);
      } else if (message.type === "error") {
        this.callbacks.onError(message.code, message.error);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnection.
    };

    ws.onclose = (event) => {
      if (this.socket !== ws) {
        return;
      }
      this.clearTimers();
      this.socket = null;

      if (this.closedByClient) {
        this.setStatus("closed");
        return;
      }

      // Fatal codes: 4001 unauthorized, 4004 expired, 4009 superseded by another tab.
      if (event.code === 4001 || event.code === 4004 || event.code === 4009) {
        this.setStatus("closed");
        this.callbacks.onFatalClose(
          event.code,
          event.reason || "Connection closed.",
        );
        return;
      }

      this.setStatus("reconnecting");
      const delay = this.retryDelayMs;
      this.retryDelayMs = Math.min(this.retryDelayMs * 1.8, 5000);
      this.reconnectTimer = window.setTimeout(() => {
        if (!this.closedByClient) {
          this.connectNow();
        }
      }, delay);
    };
  }
}
