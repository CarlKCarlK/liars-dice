import {
  getMinimumNextBid,
  isHigherBid,
  MAX_PLAYERS,
  MIN_PLAYERS,
} from "../game/rules.js";
import type { Command, Die, PlayerView, PublicPlayer } from "../game/types.js";
import type { RoomCredentials } from "../room/protocol.js";
import {
  clearCredentials,
  createRoom,
  fetchRoomInfo,
  joinRoom,
  loadCredentials,
  loadLastPlayerName,
  RoomConnection,
  saveLastPlayerName,
  type ConnectionStatus,
} from "./connection.js";
import { buildShareUrl, renderQrSvg } from "./qr.js";

const NUMBER_WORDS: Record<number, string> = {
  1: "One",
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
  11: "Eleven",
  12: "Twelve",
  13: "Thirteen",
  14: "Fourteen",
  15: "Fifteen",
  16: "Sixteen",
  17: "Seventeen",
  18: "Eighteen",
  19: "Nineteen",
  20: "Twenty",
};

const DIE_UNICODE: Record<Die, string> = {
  1: "⚀",
  2: "⚁",
  3: "⚂",
  4: "⚃",
  5: "⚄",
  6: "⚅",
};

const DIE_PIPS: Record<Die, Array<[number, number]>> = {
  1: [[50, 50]],
  2: [
    [28, 28],
    [72, 72],
  ],
  3: [
    [28, 28],
    [50, 50],
    [72, 72],
  ],
  4: [
    [28, 28],
    [72, 28],
    [28, 72],
    [72, 72],
  ],
  5: [
    [28, 28],
    [72, 28],
    [50, 50],
    [28, 72],
    [72, 72],
  ],
  6: [
    [28, 24],
    [72, 24],
    [28, 50],
    [72, 50],
    [28, 76],
    [72, 76],
  ],
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatQuantityWord(quantity: number): string {
  return NUMBER_WORDS[quantity] ?? String(quantity);
}

function renderDieTile(
  face: Die,
  options: {
    size?: "sm" | "md" | "lg";
    highlight?: boolean;
    dim?: boolean;
    animateDelayMs?: number;
  } = {},
): string {
  const pips = DIE_PIPS[face]
    .map(
      ([cx, cy]) =>
        `<circle cx="${cx}" cy="${cy}" r="9.5" fill="var(--die-pip)" />`,
    )
    .join("");
  const classes = ["die-tile"];
  if (options.size && options.size !== "lg") {
    classes.push(options.size);
  }
  if (options.highlight) {
    classes.push("match");
  }
  if (options.dim) {
    classes.push("dim");
  }
  let styleAttr = "";
  if (options.animateDelayMs !== undefined) {
    classes.push("reveal-anim");
    styleAttr = ` style="animation-delay:${options.animateDelayMs}ms"`;
  }

  return `<span class="${classes.join(" ")}" role="img" aria-label="Die ${face}"${styleAttr}><svg viewBox="0 0 100 100" aria-hidden="true">${pips}</svg></span>`;
}

type AppScreen =
  | { kind: "landing"; inviteCode: string | null; inviteNotice: string | null }
  | { kind: "room"; creds: RoomCredentials; view: PlayerView | null };

class LiarsDiceApp {
  private readonly root: HTMLElement;
  private screen: AppScreen = {
    kind: "landing",
    inviteCode: null,
    inviteNotice: null,
  };
  private connection: RoomConnection<Command, PlayerView> | null = null;
  private connectionStatus: ConnectionStatus = "idle";
  private toast: { text: string; tone: "error" | "info" } | null = null;
  private toastTimer: number | null = null;
  private qrSvgCache: { url: string; svg: string } | null = null;

  // Bidding draft state
  private draftQuantity = 1;
  private draftFace: Die = 1;
  private lastDraftRevision = -1;
  private lastAnimatedChallengeKey = "";

  // Finished screen tap-guard so muscle memory doesn't skip past Game Over
  private lastFinishedKey = "";
  private rematchLocked = false;
  private rematchUnlockTimer: number | null = null;

  // Form inputs preserved across re-renders on landing screen
  private nameInput = loadLastPlayerName();
  private codeInput = "";
  private busy = false;
  private showRulesModal = false;
  private showMenuModal = false;
  private confirmRestart = false;
  private confirmLeave = false;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get("room")?.trim().toUpperCase() ?? null;
    const joinAsNew = params.get("as") === "new";

    if (roomParam) {
      this.codeInput = roomParam;
      const saved = loadCredentials(roomParam, {
        skipDeviceFallback: joinAsNew,
      });
      if (saved) {
        this.enterRoom(saved);
        return;
      }
      if (joinAsNew) {
        this.nameInput = "";
      }

      const info = await fetchRoomInfo(roomParam);
      let notice: string | null = null;
      if (!info) {
        notice = `Room ${roomParam} was not found or has expired.`;
      } else if (info.phase !== "lobby") {
        notice = `Room ${roomParam} is already in progress.`;
      } else if (info.playerCount >= info.maxPlayers) {
        notice = `Room ${roomParam} is full (${info.playerCount}/${info.maxPlayers}).`;
      }

      this.screen = {
        kind: "landing",
        inviteCode: roomParam,
        inviteNotice: notice,
      };
      this.render();
      return;
    }

    this.render();
  }

  private showToast(text: string, tone: "error" | "info" = "error"): void {
    this.toast = { text, tone };
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toast = null;
      this.render();
    }, 3600);
    this.render();
  }

  private setRoomUrl(roomId: string | null): void {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    if (roomId) {
      url.searchParams.set("room", roomId);
    }
    window.history.replaceState({}, "", url.toString());
  }

  private enterRoom(creds: RoomCredentials): void {
    this.connection?.disconnect();
    this.setRoomUrl(creds.roomId);
    this.screen = { kind: "room", creds, view: null };
    this.lastDraftRevision = -1;
    this.connectionStatus = "connecting";

    const shareUrl = buildShareUrl(window.location.href, creds.roomId);
    void renderQrSvg(shareUrl).then((svg) => {
      this.qrSvgCache = { url: shareUrl, svg };
      if (this.screen.kind === "room" && this.screen.view?.phase === "lobby") {
        this.render();
      }
    });

    this.connection = new RoomConnection<Command, PlayerView>(creds, {
      onState: (_roomId, view) => {
        if (this.screen.kind !== "room") {
          return;
        }
        this.screen = { ...this.screen, view };
        this.syncDraftBid(view);
        this.syncFinishedGuard(view);
        this.render();
      },
      onError: (_code, message) => {
        this.showToast(message, "error");
      },
      onStatusChange: (status) => {
        this.connectionStatus = status;
        this.render();
      },
      onFatalClose: (code, reason) => {
        if (code === 4001 || code === 4004) {
          clearCredentials(creds.roomId);
        }
        this.connection = null;
        this.setRoomUrl(null);
        this.screen = {
          kind: "landing",
          inviteCode: null,
          inviteNotice: null,
        };
        this.showToast(reason || "Disconnected from room.", "error");
      },
    });

    this.connection.start();
    this.render();
  }

  private leaveRoom(): void {
    if (this.screen.kind === "room") {
      clearCredentials(this.screen.creds.roomId);
    }
    this.connection?.disconnect();
    this.connection = null;
    this.connectionStatus = "idle";
    this.showMenuModal = false;
    this.confirmRestart = false;
    this.confirmLeave = false;
    this.setRoomUrl(null);
    this.codeInput = "";
    this.screen = {
      kind: "landing",
      inviteCode: null,
      inviteNotice: null,
    };
    this.render();
  }

  private syncDraftBid(view: PlayerView): void {
    if (view.phase !== "bidding" || view.revision === this.lastDraftRevision) {
      return;
    }
    this.lastDraftRevision = view.revision;
    const minBid = getMinimumNextBid(view.currentBid, view.totalDice);
    if (minBid) {
      this.draftQuantity = minBid.quantity;
      this.draftFace = minBid.face;
    } else if (view.currentBid) {
      this.draftQuantity = view.currentBid.quantity;
      this.draftFace = view.currentBid.face;
    }
  }

  private syncFinishedGuard(view: PlayerView): void {
    if (view.phase !== "finished") {
      this.lastFinishedKey = "";
      this.rematchLocked = false;
      if (this.rematchUnlockTimer !== null) {
        window.clearTimeout(this.rematchUnlockTimer);
        this.rematchUnlockTimer = null;
      }
      return;
    }

    const key = `${view.round}:${view.winnerId ?? ""}:${view.revision}`;
    if (this.lastFinishedKey === "") {
      this.lastFinishedKey = key;
      this.rematchLocked = true;
      if (this.rematchUnlockTimer !== null) {
        window.clearTimeout(this.rematchUnlockTimer);
      }
      this.rematchUnlockTimer = window.setTimeout(() => {
        this.rematchLocked = false;
        this.rematchUnlockTimer = null;
        this.render();
      }, 1000);
    }
  }

  private sendCommand(command: Command): void {
    if (this.screen.kind !== "room" || !this.connection) {
      return;
    }
    this.connection.sendCommand(command, this.screen.view?.revision);
  }

  private renderStatusPill(): string {
    const labelMap: Record<ConnectionStatus, string> = {
      idle: "Offline",
      connecting: "Connecting",
      connected: "Live",
      reconnecting: "Reconnecting…",
      closed: "Disconnected",
    };
    return `<span class="status-pill ${this.connectionStatus}"><span class="status-dot"></span>${labelMap[this.connectionStatus]}</span>`;
  }

  private renderTopActions(showMenu = true): string {
    return `
      <div class="top-actions">
        <button id="open-rules-btn" class="icon-help-btn" type="button" aria-label="How to play">?</button>
        ${
          showMenu
            ? `<button id="open-menu-btn" class="icon-help-btn" type="button" aria-label="Game menu">Menu</button>`
            : ""
        }
        ${this.renderStatusPill()}
      </div>
    `;
  }

  private renderMenuModal(): string {
    if (!this.showMenuModal || this.screen.kind !== "room") {
      return "";
    }
    const { creds, view } = this.screen;
    const canRestart = Boolean(view && view.phase !== "lobby");

    return `
      <div id="menu-backdrop" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="menu-modal-title">
        <div class="modal-card">
          <div class="modal-header">
            <h2 id="menu-modal-title">Game Menu</h2>
          </div>
          <div class="menu-room-meta">Room <strong>${escapeHtml(creds.roomId)}</strong></div>
          <div class="menu-actions">
            ${
              canRestart
                ? this.confirmRestart
                  ? `<button id="menu-restart-confirm-btn" class="btn btn-danger btn-full" type="button">Confirm: Restart at 5 Dice Each</button>`
                  : `<button id="menu-restart-btn" class="btn btn-secondary btn-full" type="button">Restart Game</button>`
                : ""
            }
            <button id="menu-rules-btn" class="btn btn-secondary btn-full" type="button">How to Play</button>
            ${
              this.confirmLeave
                ? `<button id="menu-leave-confirm-btn" class="btn btn-danger btn-full" type="button">Confirm: Leave Room</button>`
                : `<button id="menu-leave-btn" class="btn btn-secondary btn-full" type="button">Leave Room</button>`
            }
            <button id="close-menu-btn" class="btn btn-ghost btn-full" type="button">Close</button>
          </div>
        </div>
      </div>
    `;
  }

  private renderRulesModal(): string {
    if (!this.showRulesModal) {
      return "";
    }
    return `
      <div id="rules-backdrop" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="rules-modal-title">
        <div class="modal-card">
          <div class="modal-header">
            <h2 id="rules-modal-title">How to Play Liar’s Dice</h2>
          </div>
          <div class="rules-callout">
            <strong>Exact face only:</strong> Bidding <strong>Four ⚃</strong> claims there are at least <strong>four 4s</strong> across everyone’s dice combined. Higher or lower numbers never count toward your bid, and <strong>1s are not wild</strong>.
          </div>
          <ul class="rules-list">
            <li><strong>Setup:</strong> Everyone starts with 5 secret dice rolled each round.</li>
            <li><strong>Your turn:</strong> Either <strong>Raise bid</strong> or <strong>Challenge</strong> the previous bid.</li>
            <li><strong>Higher bids:</strong> Pick a <strong>larger quantity</strong> (e.g., 4 ⚀ beats 3 ⚅), or the <strong>same quantity with a higher face</strong> (e.g., 3 ⚃ beats 3 ⚀).</li>
            <li><strong>Challenge:</strong> All dice are revealed. If there are enough matching dice, the <strong>challenger</strong> loses a die; otherwise the <strong>bidder</strong> loses a die. Lost dice are discarded (no one gains dice).</li>
            <li><strong>Winning:</strong> Players with 0 dice become spectators. Last player with dice wins!</li>
          </ul>
          <button id="close-rules-btn" class="btn btn-primary btn-full" type="button">Got it</button>
        </div>
      </div>
    `;
  }

  private renderToast(): string {
    if (!this.toast) {
      return "";
    }
    const toneClass = this.toast.tone === "info" ? " info" : "";
    return `<div class="banner-toast${toneClass}" role="status">${escapeHtml(this.toast.text)}</div>`;
  }

  private renderLanding(
    inviteCode: string | null,
    inviteNotice: string | null,
  ): string {
    const isDirectInvite = Boolean(inviteCode && !inviteNotice);
    const heroDice = [2, 4, 4, 5]
      .map((d) => renderDieTile(d as Die, { size: "sm" }))
      .join("");

    return `
      ${this.renderToast()}
      <div class="landing-card">
        <div class="hero-header">
          <div class="hero-dice">${heroDice}</div>
          <h1>Liar’s Dice</h1>
          <p class="hero-subtitle">2–4 players • Pass a QR code, play together</p>
        </div>

        ${
          inviteNotice
            ? `<div class="banner-toast">${escapeHtml(inviteNotice)}</div>`
            : ""
        }

        <div class="field-group">
          <label class="field-label" for="player-name-input">Your name</label>
          <input
            id="player-name-input"
            class="text-input"
            type="text"
            maxlength="24"
            autocomplete="nickname"
            placeholder="e.g. Nanci"
            value="${escapeHtml(this.nameInput)}"
          />
        </div>

        ${
          isDirectInvite
            ? `
              <button id="join-invite-btn" class="btn btn-primary btn-full" ${this.busy ? "disabled" : ""}>
                Join Game ${escapeHtml(inviteCode!)}
              </button>
              <button id="switch-create-btn" class="btn btn-ghost btn-full">
                Or create a new game instead
              </button>
            `
            : `
              <button id="create-game-btn" class="btn btn-primary btn-full" ${this.busy ? "disabled" : ""}>
                Create Game
              </button>

              <div class="divider-row">or join with code</div>

              <div class="join-row">
                <input
                  id="room-code-input"
                  class="text-input code-input"
                  type="text"
                  maxlength="6"
                  autocapitalize="characters"
                  autocomplete="off"
                  placeholder="ROOM"
                  value="${escapeHtml(this.codeInput)}"
                />
                <button id="join-code-btn" class="btn btn-secondary" ${this.busy ? "disabled" : ""}>
                  Join
                </button>
              </div>
            `
        }

        <button id="open-rules-btn" class="btn btn-ghost btn-full" type="button">
          ? How to play
        </button>
      </div>
    `;
  }

  private renderLobby(creds: RoomCredentials, view: PlayerView): string {
    const isHost = view.viewerId === view.hostId;
    const canStart =
      isHost &&
      view.players.length >= MIN_PLAYERS &&
      view.players.length <= MAX_PLAYERS;
    const shareUrl = buildShareUrl(window.location.href, creds.roomId);
    const qrMarkup =
      this.qrSvgCache?.url === shareUrl
        ? this.qrSvgCache.svg
        : `<span style="color:#101820;font-weight:700">QR…</span>`;

    const playersHtml = view.players
      .map((player) => {
        const badges: string[] = [];
        if (player.id === view.hostId) {
          badges.push(`<span class="tag">Host</span>`);
        }
        if (player.isBot) {
          badges.push(`<span class="tag tag-bot">Bot</span>`);
        }
        if (player.id === view.viewerId) {
          badges.push(`<span class="tag tag-muted">You</span>`);
        }
        if (!player.connected) {
          badges.push(`<span class="tag tag-muted">Offline</span>`);
        }
        if (isHost && player.isBot) {
          badges.push(
            `<button class="remove-bot-btn" data-remove-bot="${escapeHtml(player.id)}" type="button" aria-label="Remove ${escapeHtml(player.name)}">Remove</button>`,
          );
        }
        return `
          <li class="lobby-player-item">
            <span>${escapeHtml(player.name)}</span>
            <span style="display:flex;align-items:center;gap:6px">${badges.join("")}</span>
          </li>
        `;
      })
      .join("");

    const canNativeShare = typeof navigator.share === "function";
    const isLocalHost =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    const localPlayerTabUrl = `${shareUrl}&as=new`;

    return `
      <header class="top-bar">
        <div class="brand-group">
          <h1 class="app-title">Liar’s Dice</h1>
          <span class="round-badge">Lobby</span>
        </div>
        ${this.renderTopActions()}
      </header>

      ${this.renderToast()}

      <div class="lobby-content">
        <div class="qr-card">
          <div class="qr-frame">${qrMarkup}</div>
          <div class="room-code-display">${escapeHtml(creds.roomId)}</div>
          <div class="share-actions">
            <button id="copy-link-btn" class="btn btn-secondary">Copy Link</button>
            ${
              canNativeShare
                ? `<button id="share-link-btn" class="btn btn-secondary">Share</button>`
                : ""
            }
            ${
              isLocalHost && view.players.length < MAX_PLAYERS
                ? `<a class="btn btn-secondary" style="text-decoration:none" href="${escapeHtml(localPlayerTabUrl)}" target="_blank" rel="noopener">+ Test Player Tab</a>`
                : ""
            }
          </div>
        </div>

        <div class="lobby-players-card">
          <div class="section-heading">
            <span>Players</span>
            <span>${view.players.length} / ${MAX_PLAYERS}</span>
          </div>
          <ul class="lobby-player-list">${playersHtml}</ul>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px">
          ${
            isHost && view.players.length < MAX_PLAYERS
              ? `<button id="add-bot-btn" class="btn btn-secondary btn-full" type="button">+ Add Computer Player</button>`
              : ""
          }
          ${
            isHost
              ? `
                <button id="start-game-btn" class="btn btn-primary btn-full" ${canStart ? "" : "disabled"}>
                  ${
                    view.players.length < MIN_PLAYERS
                      ? `Waiting for at least ${MIN_PLAYERS} players…`
                      : "Start Game"
                  }
                </button>
              `
              : `<div class="ready-status">Waiting for host to start the game…</div>`
          }
          <button id="leave-room-btn" class="btn btn-ghost btn-full">Leave Room</button>
        </div>
      </div>
    `;
  }

  private renderPlayersStrip(view: PlayerView): string {
    return `
      <div class="players-strip">
        ${view.players
          .map((player) => {
            const isActive =
              view.phase === "bidding" && view.currentPlayerId === player.id;
            const isSelf = player.id === view.viewerId;
            const classes = ["player-chip"];
            if (isActive) classes.push("active-turn");
            if (isSelf) classes.push("is-self");
            if (player.eliminated) classes.push("eliminated");

            const diceText = player.eliminated
              ? "Out"
              : `${player.diceCount} ${player.diceCount === 1 ? "die" : "dice"}`;

            return `
              <div class="${classes.join(" ")}">
                <span class="presence-dot ${player.connected ? "" : "offline"}"></span>
                <div class="player-chip-name">${escapeHtml(player.name)}</div>
                <div class="player-chip-dice">${diceText}</div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  private renderBiddingView(view: PlayerView): string {
    const me = view.players.find((p) => p.id === view.viewerId) ?? null;
    const currentTurnPlayer = view.players.find(
      (p) => p.id === view.currentPlayerId,
    );
    const isMyTurn = view.currentPlayerId === view.viewerId;

    let bidCardInner: string;
    if (view.currentBid) {
      const bidder = view.players.find(
        (p) => p.id === view.currentBid?.playerId,
      );
      const bidderLabel =
        bidder?.id === view.viewerId
          ? "You claim at least"
          : `${escapeHtml(bidder?.name ?? "Player")} claims at least`;
      bidCardInner = `
        <div class="bid-label">${bidderLabel}</div>
        <div class="bid-display">
          <span>${escapeHtml(formatQuantityWord(view.currentBid.quantity))}</span>
          ${renderDieTile(view.currentBid.face, { size: "md" })}
        </div>
      `;
    } else {
      bidCardInner = `
        <div class="bid-label">Current bid</div>
        <div class="bid-empty">No bid yet — opening turn</div>
      `;
    }

    const myDiceHtml =
      me && me.dice && me.dice.length > 0
        ? `<div class="dice-row">${me.dice.map((d) => renderDieTile(d)).join("")}</div>`
        : `<div class="bid-empty">${me?.eliminated ? "You have 0 dice (Spectating)" : "No dice"}</div>`;

    const canBid =
      isMyTurn &&
      this.draftQuantity >= 1 &&
      this.draftQuantity <= view.totalDice &&
      isHigherBid(
        { quantity: this.draftQuantity, face: this.draftFace },
        view.currentBid,
      );
    const canChallenge = isMyTurn && view.currentBid !== null;
    const minNext = getMinimumNextBid(view.currentBid, view.totalDice);
    const mustChallenge = isMyTurn && minNext === null;

    const faceButtonsHtml = ([1, 2, 3, 4, 5, 6] as Die[])
      .map((face) => {
        const selected = face === this.draftFace ? " selected" : "";
        return `
          <button
            class="face-btn${selected}"
            data-face="${face}"
            aria-label="Face ${face}"
            aria-pressed="${face === this.draftFace}"
          >
            ${renderDieTile(face, { size: "sm" })}
          </button>
        `;
      })
      .join("");

    const turnPanelHtml = isMyTurn
      ? `
        <div class="turn-panel is-your-turn">
          <div class="turn-heading">${mustChallenge ? "Your turn — max bid reached!" : "Your turn"}</div>

          <div>
            <div class="picker-row">
              <span class="picker-label">Quantity</span>
              <span class="picker-label">${view.totalDice} dice in play</span>
            </div>
            <div class="stepper">
              <button
                id="qty-minus-btn"
                class="stepper-btn"
                aria-label="Decrease quantity"
                ${this.draftQuantity <= 1 ? "disabled" : ""}
              >−</button>
              <div class="stepper-value">${this.draftQuantity}</div>
              <button
                id="qty-plus-btn"
                class="stepper-btn"
                aria-label="Increase quantity"
                ${this.draftQuantity >= view.totalDice ? "disabled" : ""}
              >+</button>
            </div>
          </div>

          <div>
            <div class="picker-label" style="margin-bottom:5px">Face</div>
            <div class="face-grid">${faceButtonsHtml}</div>
          </div>

          <div class="action-buttons">
            <button id="raise-bid-btn" class="btn btn-primary" ${canBid ? "" : "disabled"}>
              ${view.currentBid ? "Raise bid" : "Place bid"}
            </button>
            <button id="challenge-btn" class="btn btn-danger" ${canChallenge ? "" : "disabled"}>
              Challenge
            </button>
          </div>
        </div>
      `
      : `
        <div class="turn-panel">
          <div class="waiting-panel">
            <div class="waiting-title">
              ${
                me?.eliminated
                  ? `Spectating • ${escapeHtml(currentTurnPlayer?.name ?? "Someone")}’s turn`
                  : `${escapeHtml(currentTurnPlayer?.name ?? "Someone")}’s turn`
              }
            </div>
            <div class="waiting-sub">
              ${
                view.currentBid
                  ? `Waiting to raise or challenge ${formatQuantityWord(view.currentBid.quantity).toLowerCase()} ${view.currentBid.face}s…`
                  : "Waiting for the opening bid…"
              }
            </div>
          </div>
        </div>
      `;

    return `
      <header class="top-bar">
        <div class="brand-group">
          <h1 class="app-title">Liar’s Dice</h1>
          <span class="round-badge">Round ${view.round}</span>
        </div>
        ${this.renderTopActions()}
      </header>

      ${this.renderToast()}

      <div class="game-layout">
        ${this.renderPlayersStrip(view)}
        <section class="bid-card">${bidCardInner}</section>
        <section class="my-dice-card">
          <div class="my-dice-label">Your dice</div>
          ${myDiceHtml}
        </section>
        ${turnPanelHtml}
      </div>
    `;
  }

  private renderRevealOrFinishedView(view: PlayerView): string {
    const challenge = view.lastChallenge;
    const isFinished = view.phase === "finished";
    const winner = view.players.find((p) => p.id === view.winnerId) ?? null;
    const me = view.players.find((p) => p.id === view.viewerId) ?? null;

    const challengeKey = challenge
      ? `${view.round}:${challenge.challengerId}:${challenge.bid.quantity}:${challenge.bid.face}`
      : "";
    const shouldAnimate =
      challengeKey !== "" && challengeKey !== this.lastAnimatedChallengeKey;
    if (shouldAnimate) {
      this.lastAnimatedChallengeKey = challengeKey;
    }

    let summaryHtml = "";
    let revealRowsHtml = "";

    if (challenge) {
      const challenger = view.players.find(
        (p) => p.id === challenge.challengerId,
      );
      const bidder = view.players.find((p) => p.id === challenge.bidderId);
      const loser = view.players.find((p) => p.id === challenge.loserId);

      const faceGlyph = DIE_UNICODE[challenge.bid.face];
      const headline = challenge.bidWasCorrect
        ? `${escapeHtml(bidder?.name ?? "Bidder")}’s bid held!`
        : `${escapeHtml(challenger?.name ?? "Challenger")} caught the bluff!`;

      const lossNote = challenge.eliminated
        ? `${escapeHtml(loser?.name ?? "Player")} lost their last die and is out!`
        : `${escapeHtml(loser?.name ?? "Player")} loses a die.`;

      summaryHtml = `
        <div class="reveal-summary">
          <div class="reveal-headline ${challenge.loserId === view.viewerId ? "loss" : "win"}">
            ${headline}
          </div>
          <div class="reveal-sub">
            Found <strong>${challenge.actualCount} × ${faceGlyph}</strong> (needed at least <strong>${challenge.bid.quantity}</strong>). ${lossNote}
          </div>
        </div>
      `;

      let dieIndex = 0;
      revealRowsHtml = view.players
        .map((player: PublicPlayer) => {
          const dice = challenge.revealedDice[player.id] ?? [];
          if (dice.length === 0) {
            return "";
          }
          const tiles = dice
            .map((die) => {
              const isMatch = die === challenge.bid.face;
              const delay = shouldAnimate ? dieIndex * 65 : undefined;
              dieIndex += 1;
              return renderDieTile(die, {
                size: "sm",
                highlight: isMatch,
                dim: !isMatch,
                ...(delay !== undefined ? { animateDelayMs: delay } : {}),
              });
            })
            .join("");

          return `
            <div class="reveal-player-row">
              <div class="reveal-player-name">${escapeHtml(player.name)}</div>
              <div class="reveal-dice-group">${tiles}</div>
            </div>
          `;
        })
        .join("");
    }

    const survivors = view.players.filter((p) => !p.eliminated);
    const readyCount = survivors.filter((p) => p.ready).length;

    const winnerHeaderHtml = isFinished
      ? `
        <div class="winner-banner">
          <div class="winner-kicker">🏆 Game Over</div>
          <h2>${
            winner?.id === view.viewerId
              ? "You win!"
              : `${escapeHtml(winner?.name ?? "Someone")} wins!`
          }</h2>
        </div>
      `
      : "";

    let footerHtml: string;
    if (isFinished) {
      footerHtml = `
        <div style="display:flex;gap:8px">
          <button id="rematch-btn" class="btn btn-gold" style="flex:1" ${this.rematchLocked ? "disabled" : ""}>
            Play Again
          </button>
          <button id="leave-room-btn" class="btn btn-secondary">
            New Room
          </button>
        </div>
      `;
    } else if (me && !me.eliminated) {
      footerHtml = `
        <div class="ready-status">${readyCount} / ${survivors.length} players ready for Round ${view.round + 1}</div>
        <button id="ready-btn" class="btn btn-primary btn-full" ${me.ready ? "disabled" : ""}>
          ${me.ready ? "Waiting for others…" : "Ready for next round"}
        </button>
      `;
    } else {
      footerHtml = `
        <div class="ready-status">
          Spectating • ${readyCount} / ${survivors.length} surviving players ready…
        </div>
      `;
    }

    return `
      <header class="top-bar">
        <div class="brand-group">
          <h1 class="app-title">Liar’s Dice</h1>
          <span class="round-badge${isFinished ? " finished" : ""}">${isFinished ? "Game Over" : `Round ${view.round}`}</span>
        </div>
        ${this.renderTopActions()}
      </header>

      ${this.renderToast()}

      <div class="game-layout">
        ${this.renderPlayersStrip(view)}
        <section class="reveal-panel${isFinished ? " is-finished" : ""}">
          ${winnerHeaderHtml}
          ${summaryHtml}
          <div class="reveal-grid">${revealRowsHtml}</div>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${footerHtml}
          </div>
        </section>
      </div>
    `;
  }

  private render(): void {
    const modalHtml = this.renderRulesModal() + this.renderMenuModal();

    if (this.screen.kind === "landing") {
      this.root.innerHTML =
        this.renderLanding(this.screen.inviteCode, this.screen.inviteNotice) +
        modalHtml;
      this.bindLandingEvents();
      this.bindOverlayEvents();
      return;
    }

    const { creds, view } = this.screen;
    if (!view) {
      this.root.innerHTML = `
        <header class="top-bar">
          <div class="brand-group">
            <h1 class="app-title">Liar’s Dice</h1>
            <span class="round-badge">${escapeHtml(creds.roomId)}</span>
          </div>
          ${this.renderTopActions(false)}
        </header>
        ${this.renderToast()}
        <div class="loading-screen">
          <p>Connecting to room ${escapeHtml(creds.roomId)}…</p>
          <button id="leave-room-btn" class="btn btn-ghost">Cancel</button>
        </div>
        ${modalHtml}
      `;
      this.root
        .querySelector("#leave-room-btn")
        ?.addEventListener("click", () => this.leaveRoom());
      this.bindOverlayEvents();
      return;
    }

    if (view.phase === "lobby") {
      this.root.innerHTML = this.renderLobby(creds, view) + modalHtml;
      this.bindLobbyEvents(creds);
      this.bindOverlayEvents();
      return;
    }

    if (view.phase === "bidding") {
      this.root.innerHTML = this.renderBiddingView(view) + modalHtml;
      this.bindBiddingEvents(view);
      this.bindOverlayEvents();
      return;
    }

    this.root.innerHTML = this.renderRevealOrFinishedView(view) + modalHtml;
    this.bindRevealEvents();
    this.bindOverlayEvents();
  }

  private bindOverlayEvents(): void {
    this.root
      .querySelector("#open-rules-btn")
      ?.addEventListener("click", () => {
        this.showMenuModal = false;
        this.showRulesModal = true;
        this.render();
      });

    this.root
      .querySelector("#close-rules-btn")
      ?.addEventListener("click", () => {
        this.showRulesModal = false;
        this.render();
      });

    this.root
      .querySelector("#rules-backdrop")
      ?.addEventListener("click", (event) => {
        if (event.target === event.currentTarget) {
          this.showRulesModal = false;
          this.render();
        }
      });

    this.root
      .querySelector("#open-menu-btn")
      ?.addEventListener("click", () => {
        this.showRulesModal = false;
        this.showMenuModal = true;
        this.confirmRestart = false;
        this.confirmLeave = false;
        this.render();
      });

    this.root
      .querySelector("#close-menu-btn")
      ?.addEventListener("click", () => {
        this.showMenuModal = false;
        this.confirmRestart = false;
        this.confirmLeave = false;
        this.render();
      });

    this.root
      .querySelector("#menu-backdrop")
      ?.addEventListener("click", (event) => {
        if (event.target === event.currentTarget) {
          this.showMenuModal = false;
          this.confirmRestart = false;
          this.confirmLeave = false;
          this.render();
        }
      });

    this.root
      .querySelector("#menu-rules-btn")
      ?.addEventListener("click", () => {
        this.showMenuModal = false;
        this.showRulesModal = true;
        this.render();
      });

    this.root
      .querySelector("#menu-restart-btn")
      ?.addEventListener("click", () => {
        this.confirmRestart = true;
        this.confirmLeave = false;
        this.render();
      });

    this.root
      .querySelector("#menu-restart-confirm-btn")
      ?.addEventListener("click", () => {
        this.showMenuModal = false;
        this.confirmRestart = false;
        this.sendCommand({ type: "restart" });
        this.render();
      });

    this.root
      .querySelector("#menu-leave-btn")
      ?.addEventListener("click", () => {
        if (this.screen.kind === "room" && this.screen.view?.phase === "lobby") {
          this.leaveRoom();
          return;
        }
        this.confirmLeave = true;
        this.confirmRestart = false;
        this.render();
      });

    this.root
      .querySelector("#menu-leave-confirm-btn")
      ?.addEventListener("click", () => {
        this.leaveRoom();
      });
  }

  private bindLandingEvents(): void {
    const nameEl = this.root.querySelector<HTMLInputElement>(
      "#player-name-input",
    );
    const codeEl =
      this.root.querySelector<HTMLInputElement>("#room-code-input");

    nameEl?.addEventListener("input", () => {
      this.nameInput = nameEl.value;
      saveLastPlayerName(this.nameInput.trim());
    });

    codeEl?.addEventListener("input", () => {
      this.codeInput = codeEl.value.toUpperCase().replace(/[^A-Z2-9]/g, "");
      codeEl.value = this.codeInput;
    });

    const handleCreate = async () => {
      const name = this.nameInput.trim();
      if (!name) {
        this.showToast("Please enter your name first.");
        nameEl?.focus();
        return;
      }
      this.busy = true;
      this.render();
      try {
        const creds = await createRoom(name);
        this.busy = false;
        this.enterRoom(creds);
      } catch (err) {
        this.busy = false;
        this.showToast(
          err instanceof Error ? err.message : "Could not create game.",
        );
      }
    };

    const handleJoin = async (roomCode: string) => {
      const name = this.nameInput.trim();
      const code = roomCode.trim().toUpperCase();
      if (!name) {
        this.showToast("Please enter your name first.");
        nameEl?.focus();
        return;
      }
      if (code.length !== 6) {
        this.showToast("Enter a 6-character room code.");
        codeEl?.focus();
        return;
      }
      this.busy = true;
      this.render();
      try {
        const creds = await joinRoom(code, name);
        this.busy = false;
        this.enterRoom(creds);
      } catch (err) {
        this.busy = false;
        this.showToast(
          err instanceof Error ? err.message : "Could not join game.",
        );
      }
    };

    this.root
      .querySelector("#create-game-btn")
      ?.addEventListener("click", () => void handleCreate());

    this.root
      .querySelector("#join-code-btn")
      ?.addEventListener("click", () => void handleJoin(this.codeInput));

    this.root
      .querySelector("#join-invite-btn")
      ?.addEventListener("click", () => {
        if (this.screen.kind === "landing" && this.screen.inviteCode) {
          void handleJoin(this.screen.inviteCode);
        }
      });

    this.root
      .querySelector("#switch-create-btn")
      ?.addEventListener("click", () => {
        this.setRoomUrl(null);
        this.codeInput = "";
        this.screen = {
          kind: "landing",
          inviteCode: null,
          inviteNotice: null,
        };
        this.render();
      });
  }

  private bindLobbyEvents(creds: RoomCredentials): void {
    const shareUrl = buildShareUrl(window.location.href, creds.roomId);

    this.root
      .querySelector("#copy-link-btn")
      ?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(shareUrl);
          this.showToast("Shareable game link copied!", "info");
        } catch {
          this.showToast(`Share code: ${creds.roomId}`, "info");
        }
      });

    this.root
      .querySelector("#share-link-btn")
      ?.addEventListener("click", async () => {
        try {
          await navigator.share({
            title: "Join my Liar’s Dice game",
            text: `Join Liar’s Dice room ${creds.roomId}`,
            url: shareUrl,
          });
        } catch {
          // User cancelled share sheet.
        }
      });

    this.root
      .querySelector("#add-bot-btn")
      ?.addEventListener("click", () => {
        this.sendCommand({ type: "add_bot" });
      });

    this.root
      .querySelectorAll<HTMLButtonElement>("[data-remove-bot]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const botId = btn.dataset["removeBot"];
          if (botId) {
            this.sendCommand({ type: "remove_bot", playerId: botId });
          }
        });
      });

    this.root
      .querySelector("#start-game-btn")
      ?.addEventListener("click", () => {
        this.sendCommand({ type: "start" });
      });

    this.root
      .querySelector("#leave-room-btn")
      ?.addEventListener("click", () => this.leaveRoom());
  }

  private bindBiddingEvents(view: PlayerView): void {
    this.root.querySelector("#qty-minus-btn")?.addEventListener("click", () => {
      if (this.draftQuantity > 1) {
        this.draftQuantity -= 1;
        this.render();
      }
    });

    this.root.querySelector("#qty-plus-btn")?.addEventListener("click", () => {
      if (this.draftQuantity < view.totalDice) {
        this.draftQuantity += 1;
        this.render();
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>(".face-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const face = Number(btn.dataset["face"]) as Die;
        if (face >= 1 && face <= 6) {
          this.draftFace = face;
          this.render();
        }
      });
    });

    this.root.querySelector("#raise-bid-btn")?.addEventListener("click", () => {
      this.sendCommand({
        type: "bid",
        quantity: this.draftQuantity,
        face: this.draftFace,
      });
    });

    this.root.querySelector("#challenge-btn")?.addEventListener("click", () => {
      this.sendCommand({ type: "challenge" });
    });
  }

  private bindRevealEvents(): void {
    this.root.querySelector("#ready-btn")?.addEventListener("click", () => {
      this.sendCommand({ type: "ready" });
    });

    this.root.querySelector("#rematch-btn")?.addEventListener("click", () => {
      this.sendCommand({ type: "rematch" });
    });

    this.root
      .querySelector("#leave-room-btn")
      ?.addEventListener("click", () => this.leaveRoom());
  }
}

const appRoot = document.getElementById("app");
if (appRoot) {
  const app = new LiarsDiceApp(appRoot);
  void app.init();
}
