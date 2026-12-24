import { describe, expect, it } from "vitest";
import { buildShareUrl } from "../src/client/qr.js";
import { liarsDiceAdapter } from "../src/game/adapter.js";
import { ROOM_TTL_MS, RoomManager } from "../src/room/manager.js";

describe("room manager: reconnection, security, deduplication, and expiry", () => {
  it("issues private unguessable reconnection tokens and keeps tokens out of share URLs", () => {
    let now = 1_000_000;
    const { room, hostId, token: hostToken } = RoomManager.create(
      "ABCD23",
      "Nanci",
      liarsDiceAdapter,
      { now: () => now },
    );

    const joined = room.joinPlayer("Ben");
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;

    expect(hostToken).not.toBe(joined.token);
    expect(room.authenticate(hostId, hostToken)).toBe(true);
    expect(room.authenticate(joined.playerId, joined.token)).toBe(true);
    expect(room.authenticate(hostId, joined.token)).toBe(false);
    expect(room.authenticate(hostId, "wrong-token")).toBe(false);

    const shareUrl = buildShareUrl(
      "https://carlkcarlk.github.io/liars-dice/",
      room.roomId,
    );
    expect(shareUrl).toBe("https://carlkcarlk.github.io/liars-dice/?room=ABCD23");
    expect(shareUrl).not.toContain(hostToken);
    expect(shareUrl).not.toContain(joined.token);

    const localShareUrl = buildShareUrl("http://localhost:8787/?room=OLD123", room.roomId);
    expect(localShareUrl).toBe("http://localhost:8787/?room=ABCD23");
  });

  it("supports disconnection, reconnection, snapshot restoration (hibernation), and host-free play once started", () => {
    let now = 2_000_000;
    const { room, hostId, token: hostToken } = RoomManager.create(
      "GAME77",
      "Nanci",
      liarsDiceAdapter,
      { now: () => now },
    );

    const p2 = room.joinPlayer("Ben");
    const p3 = room.joinPlayer("Emi");
    expect(p2.ok && p3.ok).toBe(true);
    if (!p2.ok || !p3.ok) return;

    room.setConnected(hostId, true);
    room.setConnected(p2.playerId, true);
    room.setConnected(p3.playerId, true);

    const startRes = room.handleCommand(hostId, { type: "start" });
    expect(startRes.ok).toBe(true);

    // Host disconnects mid-game
    room.setConnected(hostId, false);
    const viewForBen = room.getViewForPlayer(p2.playerId);
    expect(viewForBen.players.find((p) => p.id === hostId)?.connected).toBe(false);
    expect(viewForBen.players.find((p) => p.id === p2.playerId)?.connected).toBe(true);
    // Hidden dice remain isolated
    expect(viewForBen.players.find((p) => p.id === hostId)?.dice).toBeNull();
    expect(viewForBen.players.find((p) => p.id === p2.playerId)?.dice).toHaveLength(5);

    // Simulate Durable Object hibernation & reload from persisted snapshot
    const persisted = JSON.parse(JSON.stringify(room.toSnapshot()));
    const restored = RoomManager.fromSnapshot(persisted, liarsDiceAdapter, {
      now: () => now,
    });

    // Host reconnects with original private token
    expect(restored.authenticate(hostId, hostToken)).toBe(true);
    restored.setConnected(hostId, true);
    restored.setConnected(p2.playerId, true);
    restored.setConnected(p3.playerId, true);

    const starter = restored.state.currentPlayerId!;
    const bidRes = restored.handleCommand(starter, {
      type: "bid",
      quantity: 2,
      face: 3,
    });
    expect(bidRes.ok).toBe(true);
    expect(restored.state.currentBid).toEqual({
      playerId: starter,
      quantity: 2,
      face: 3,
    });
  });

  it("rejects duplicate commandIds, stale revisions, and malformed commands", () => {
    const { room, hostId } = RoomManager.create(
      "DUP123",
      "Nanci",
      liarsDiceAdapter,
    );
    const p2 = room.joinPlayer("Ben");
    expect(p2.ok).toBe(true);
    if (!p2.ok) return;

    const revBeforeStart = room.state.revision;
    const firstStart = room.handleCommand(
      hostId,
      { type: "start" },
      { commandId: "cmd-start-1", expectedRevision: revBeforeStart },
    );
    expect(firstStart.ok).toBe(true);

    // Exact duplicate commandId is rejected
    const duplicateStart = room.handleCommand(
      hostId,
      { type: "start" },
      { commandId: "cmd-start-1" },
    );
    expect(duplicateStart.ok).toBe(false);
    if (!duplicateStart.ok) {
      expect(duplicateStart.code).toBe("DUPLICATE_COMMAND");
    }

    // Stale revision is rejected
    const starter = room.state.currentPlayerId!;
    const staleBid = room.handleCommand(
      starter,
      { type: "bid", quantity: 1, face: 2 },
      { commandId: "cmd-bid-stale", expectedRevision: revBeforeStart },
    );
    expect(staleBid.ok).toBe(false);
    if (!staleBid.ok) {
      expect(staleBid.code).toBe("STALE_STATE");
    }

    // Malformed command is rejected
    const badCmd = room.handleCommand(starter, { type: "bid", quantity: "two", face: 9 });
    expect(badCmd.ok).toBe(false);
    if (!badCmd.ok) {
      expect(badCmd.code).toBe("INVALID_COMMAND");
    }
  });

  it("expires inactive rooms after 24 hours", () => {
    let now = 10_000;
    const { room, hostId, token } = RoomManager.create(
      "OLD999",
      "Nanci",
      liarsDiceAdapter,
      { now: () => now },
    );

    expect(room.isExpired()).toBe(false);

    // Just before 24 hours: still active
    now += ROOM_TTL_MS - 1;
    expect(room.isExpired()).toBe(false);
    expect(room.authenticate(hostId, token)).toBe(true);

    // At 24 hours: expired
    now += 1;
    expect(room.isExpired()).toBe(true);
    expect(room.authenticate(hostId, token)).toBe(false);

    const joinExpired = room.joinPlayer("Ben");
    expect(joinExpired.ok).toBe(false);
    if (!joinExpired.ok) {
      expect(joinExpired.code).toBe("ROOM_EXPIRED");
    }
  });
});
