export type Die = 1 | 2 | 3 | 4 | 5 | 6;
export type PlayerId = string;

export type Bid = {
  playerId: PlayerId;
  quantity: number;
  face: Die;
};

export type Player = {
  id: PlayerId;
  name: string;
  dice: Die[];
  isBot?: boolean;
};

export type Phase = "lobby" | "bidding" | "reveal" | "finished";

export type ChallengeResult = {
  challengerId: PlayerId;
  bidderId: PlayerId;
  bid: Bid;
  actualCount: number;
  bidWasCorrect: boolean;
  loserId: PlayerId;
  eliminated: boolean;
  nextStarterId: PlayerId | null;
  revealedDice: Record<PlayerId, Die[]>;
};

export type GameState = {
  hostId: PlayerId;
  players: Player[];
  phase: Phase;
  round: number;
  currentPlayerId: PlayerId | null;
  currentBid: Bid | null;
  winnerId: PlayerId | null;
  revision: number;
  readyPlayerIds: PlayerId[];
  lastChallenge: ChallengeResult | null;
};

export type Command =
  | { type: "start" }
  | { type: "bid"; quantity: number; face: Die }
  | { type: "challenge" }
  | { type: "ready" }
  | { type: "rematch" }
  | { type: "restart" }
  | { type: "add_bot" }
  | { type: "remove_bot"; playerId: PlayerId };

export type PublicPlayer = {
  id: PlayerId;
  name: string;
  diceCount: number;
  dice: Die[] | null;
  eliminated: boolean;
  connected: boolean;
  ready: boolean;
  isBot: boolean;
};

export type PlayerView = {
  viewerId: PlayerId;
  hostId: PlayerId;
  players: PublicPlayer[];
  phase: Phase;
  round: number;
  currentPlayerId: PlayerId | null;
  currentBid: Bid | null;
  winnerId: PlayerId | null;
  revision: number;
  totalDice: number;
  lastChallenge: ChallengeResult | null;
};

export type RuleResult =
  | { ok: true; state: GameState }
  | { ok: false; code: string; error: string };
