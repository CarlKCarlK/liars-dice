import { getMinimumNextBid, isHigherBid, totalDiceInPlay } from "./rules.js";
import type { Rng } from "./random.js";
import type { Command, Die, GameState, PlayerId } from "./types.js";

/**
 * Simple, slightly noisy computer player for Liar's Dice.
 * Always produces a legal command, while intentionally playing imperfectly
 * so humans can bluff, trap, and beat bots comfortably.
 */
export function chooseBotCommand(
  state: GameState,
  botId: PlayerId,
  rng: Rng,
): Command | null {
  const bot = state.players.find((p) => p.id === botId);
  if (!bot || !bot.isBot || bot.dice.length === 0) {
    return null;
  }

  if (state.phase === "reveal") {
    if (state.readyPlayerIds.includes(botId)) {
      return null;
    }
    return { type: "ready" };
  }

  if (state.phase !== "bidding" || state.currentPlayerId !== botId) {
    return null;
  }

  const totalDice = totalDiceInPlay(state.players);
  const minNext = getMinimumNextBid(state.currentBid, totalDice);

  // Opening bid of the round: pick one of the bot's own faces (usually) or a random bluff face
  if (state.currentBid === null) {
    const face: Die =
      rng.nextInt(100) < 75
        ? bot.dice[rng.nextInt(bot.dice.length)]!
        : ((rng.nextInt(6) + 1) as Die);
    const ownCount = bot.dice.filter((d) => d === face).length;
    const baseQty = Math.max(1, ownCount);
    const bump = rng.nextInt(100) < 35 ? 1 : 0;
    const quantity = Math.min(totalDice, baseQty + bump);
    return { type: "bid", quantity, face };
  }

  // If no higher bid is legally possible, must challenge
  if (minNext === null) {
    return { type: "challenge" };
  }

  // Rough estimate of how many matching dice might exist on the table
  const currentBid = state.currentBid;
  const ownMatching = bot.dice.filter((d) => d === currentBid.face).length;
  const unknownDice = Math.max(0, totalDice - bot.dice.length);
  const expectedUnknown = unknownDice / 6;
  const estimatedTotal = ownMatching + expectedUnknown;

  let challengeChance = 15;
  if (currentBid.quantity > estimatedTotal + 1.5) {
    challengeChance = 82;
  } else if (currentBid.quantity > estimatedTotal + 0.6) {
    challengeChance = 50;
  } else if (currentBid.quantity > estimatedTotal) {
    challengeChance = 28;
  }

  if (rng.nextInt(100) < challengeChance) {
    return { type: "challenge" };
  }

  // Raise: either pick the minimum legal bid or try a face the bot holds
  const candidate = pickBotRaise(bot.dice, currentBid, minNext, totalDice, rng);
  return { type: "bid", quantity: candidate.quantity, face: candidate.face };
}

function pickBotRaise(
  ownDice: readonly Die[],
  currentBid: { quantity: number; face: Die },
  minNext: { quantity: number; face: Die },
  totalDice: number,
  rng: Rng,
): { quantity: number; face: Die } {
  // 55% of the time, just make the smallest legal raise
  if (rng.nextInt(100) < 55) {
    return minNext;
  }

  // Otherwise try switching to a face the bot actually holds
  const preferredFace = ownDice[rng.nextInt(ownDice.length)]!;
  const sameQtyCandidate = { quantity: currentBid.quantity, face: preferredFace };
  if (
    sameQtyCandidate.quantity <= totalDice &&
    isHigherBid(sameQtyCandidate, { playerId: "", ...currentBid })
  ) {
    return sameQtyCandidate;
  }

  const nextQtyCandidate = {
    quantity: currentBid.quantity + 1,
    face: preferredFace,
  };
  if (
    nextQtyCandidate.quantity <= totalDice &&
    isHigherBid(nextQtyCandidate, { playerId: "", ...currentBid })
  ) {
    return nextQtyCandidate;
  }

  return minNext;
}
