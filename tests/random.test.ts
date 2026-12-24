import { describe, expect, it } from "vitest";
import {
  createCryptoRng,
  cryptoRandomInt,
  generateRoomCode,
} from "../src/game/random.js";

describe("fair random generation", () => {
  it("uses rejection sampling to eliminate modulo bias", () => {
    // 2^32 = 4294967296. For maxExclusive = 6, 2^32 % 6 = 4,
    // so values >= 4294967292 must be rejected.
    const sequence = [
      4294967295, // rejected
      4294967294, // rejected
      4294967292, // rejected
      4294967291, // accepted: 4294967291 % 6 = 5
    ];
    let index = 0;

    const result = cryptoRandomInt(6, (arr) => {
      arr[0] = sequence[index]!;
      index += 1;
      return arr;
    });

    expect(result).toBe(5);
    expect(index).toBe(4);
  });

  it("rolls valid dice in 1..6 sorted ascending", () => {
    const rng = createCryptoRng();
    const rolls = rng.rollDice(50);

    expect(rolls).toHaveLength(50);
    for (let i = 0; i < rolls.length; i += 1) {
      expect(rolls[i]).toBeGreaterThanOrEqual(1);
      expect(rolls[i]).toBeLessThanOrEqual(6);
      if (i > 0) {
        expect(rolls[i]!).toBeGreaterThanOrEqual(rolls[i - 1]!);
      }
    }
  });

  it("generates unique unguessable tokens and readable room codes", () => {
    const rng = createCryptoRng();
    const token1 = rng.randomToken(32);
    const token2 = rng.randomToken(32);

    expect(token1).not.toBe(token2);
    expect(token1.length).toBeGreaterThanOrEqual(40);
    expect(/^[A-Za-z0-9_-]+$/.test(token1)).toBe(true);

    const code = generateRoomCode(rng, 6);
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(code).not.toMatch(/[01OIL]/);
  });
});
