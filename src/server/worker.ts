import { createCryptoRng, generateRoomCode } from "../game/random.js";
import { GameRoom, type Env } from "./room.js";

export { GameRoom };

const ROOM_CODE_PATTERN = /^[A-Z2-9]{6}$/;

const ALLOWED_ORIGINS = new Set([
  "https://carlkcarlk.github.io",
  "https://liars-dice.kadie-sites.workers.dev",
  "http://localhost:8787",
  "http://127.0.0.1:8787",
]);

function getAllowedCorsOrigin(request: Request): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) {
    return null;
  }
  if (ALLOWED_ORIGINS.has(origin)) {
    return origin;
  }
  const requestOrigin = new URL(request.url).origin;
  if (origin === requestOrigin) {
    return origin;
  }
  return null;
}

function withCorsHeaders(request: Request, response: Response): Response {
  const allowedOrigin = getAllowedCorsOrigin(request);
  if (!allowedOrigin) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", allowedOrigin);
  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  headers.set("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonError(
  request: Request,
  code: string,
  error: string,
  status: number,
): Response {
  const response = new Response(JSON.stringify({ code, error }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
  return withCorsHeaders(request, response);
}

function getRoomStub(
  env: Env,
  roomCode: string,
): DurableObjectStub<GameRoom> {
  const id = env.GAME_ROOMS.idFromName(roomCode);
  return env.GAME_ROOMS.get(id);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Handle CORS preflight for API routes
    if (url.pathname.startsWith("/api/") && request.method === "OPTIONS") {
      const allowedOrigin = getAllowedCorsOrigin(request);
      if (!allowedOrigin) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": allowedOrigin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
          Vary: "Origin",
        },
      });
    }

    // Create a new game room
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as {
        name?: unknown;
      } | null;
      const rng = createCryptoRng();

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const roomCode = generateRoomCode(rng, 6);
        const stub = getRoomStub(env, roomCode);
        const res = await stub.fetch("https://room.internal/create", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ roomId: roomCode, name: body?.name ?? "" }),
        });

        if (res.status !== 409) {
          return withCorsHeaders(request, res);
        }
      }

      return jsonError(
        request,
        "ROOM_GENERATION_FAILED",
        "Could not allocate a unique room code. Please try again.",
        503,
      );
    }

    // Room-specific API routes: /api/rooms/:code, /api/rooms/:code/join, /api/rooms/:code/ws
    const roomMatch = /^\/api\/rooms\/([^/]+)(?:\/(join|ws))?$/.exec(
      url.pathname,
    );
    if (roomMatch) {
      const roomCode = decodeURIComponent(roomMatch[1]!).trim().toUpperCase();
      const action = roomMatch[2];

      if (!ROOM_CODE_PATTERN.test(roomCode)) {
        return jsonError(request, "INVALID_ROOM_CODE", "Invalid room code.", 400);
      }

      const stub = getRoomStub(env, roomCode);

      if (!action && request.method === "GET") {
        const res = await stub.fetch("https://room.internal/info", {
          method: "GET",
        });
        return withCorsHeaders(request, res);
      }

      if (action === "join" && request.method === "POST") {
        const res = await stub.fetch("https://room.internal/join", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await request.text(),
        });
        return withCorsHeaders(request, res);
      }

      if (action === "ws" && request.method === "GET") {
        const wsRequest = new Request("https://room.internal/ws", {
          method: "GET",
          headers: request.headers,
        });
        return stub.fetch(wsRequest);
      }

      return jsonError(
        request,
        "METHOD_NOT_ALLOWED",
        "Method not allowed.",
        405,
      );
    }

    // Serve static client assets (HTML, CSS, JS)
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
