import type { Die } from "./types.js";

export interface Rng {
  /** Returns a uniformly distributed integer in [0, maxExclusive). */
  nextInt(maxExclusive: number): number;
  /** Returns a fair six-sided die roll in 1..6. */
  rollDie(): Die;
  /** Returns count fair six-sided die rolls sorted ascending. */
  rollDice(count: number): Die[];
  /** Returns an unguessable base64url token with byteLength bytes of entropy. */
  randomToken(byteLength?: number): string;
}

const UINT32_RANGE = 0x1_0000_0000;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Generates an unbiased integer in [0, maxExclusive) using crypto.getRandomValues()
 * with rejection sampling to avoid modulo bias.
 */
export function cryptoRandomInt(
  maxExclusive: number,
  getRandomValues: (array: Uint32Array) => Uint32Array = (arr) =>
    crypto.getRandomValues(arr),
): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0 || maxExclusive > UINT32_RANGE) {
    throw new RangeError(`maxExclusive must be an integer in [1, ${UINT32_RANGE}]`);
  }
  if (maxExclusive === 1) {
    return 0;
  }

  const limit = UINT32_RANGE - (UINT32_RANGE % maxExclusive);
  const buffer = new Uint32Array(1);

  while (true) {
    getRandomValues(buffer);
    const value = buffer[0]!;
    if (value < limit) {
      return value % maxExclusive;
    }
  }
}

export function createCryptoRng(): Rng {
  const nextInt = (maxExclusive: number): number => cryptoRandomInt(maxExclusive);

  const rollDie = (): Die => (nextInt(6) + 1) as Die;

  const rollDice = (count: number): Die[] => {
    const dice: Die[] = [];
    for (let i = 0; i < count; i += 1) {
      dice.push(rollDie());
    }
    dice.sort((a, b) => a - b);
    return dice;
  };

  const randomToken = (byteLength = 32): string => {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return bytesToBase64Url(bytes);
  };

  return {
    nextInt,
    rollDie,
    rollDice,
    randomToken,
  };
}

const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateRoomCode(rng: Rng, length = 6): string {
  let code = "";
  for (let i = 0; i < length; i += 1) {
    code += ROOM_CODE_ALPHABET[rng.nextInt(ROOM_CODE_ALPHABET.length)]!;
  }
  return code;
}
