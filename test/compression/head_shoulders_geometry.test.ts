import { describe, expect, it } from 'vitest';
import { detectHeadShoulders } from '../../src/compression/patterns.js';
import type { PatternHit, Swing } from '../../src/compression/types.js';

const ATR = 2;

/** left shoulder, neckline, head, neckline, right shoulder — for a top, or mirrored around 100. */
function formation(prices: [number, number, number, number, number], inverse = false): Swing[] {
  return prices.map((price, i) => ({
    index: i * 5,
    ts: 1_700_000_000 + i * 5 * 3_600,
    price: inverse ? 200 - price : price,
    kind: (i % 2 === 0) !== inverse ? 'high' : 'low',
  })) as Swing[];
}

function detect(prices: [number, number, number, number, number], inverse = false, atr = ATR): PatternHit[] {
  const kind = inverse ? 'inverse_head_shoulders' : 'head_shoulders';
  return detectHeadShoulders(formation(prices, inverse), atr).filter((hit) => hit.kind === kind);
}

describe.each([['top', false], ['inverse', true]] as const)('head and shoulders geometry (%s)', (_name, inverse) => {
  it('accepts a head that clears both shoulders', () => {
    expect(detect([105, 100, 110, 100, 105], inverse)).toHaveLength(1);
  });

  it('rejects a head level with either shoulder: that is a double or triple test', () => {
    expect(detect([109, 100, 110, 100, 106], inverse)).toHaveLength(0);
    expect(detect([106, 100, 110, 100, 109], inverse)).toHaveLength(0);
  });

  it('rejects a shoulder that never got past the opposite side of the neckline', () => {
    expect(detect([104, 100, 115, 105, 108], inverse)).toHaveLength(0);
    expect(detect([108, 105, 115, 100, 104], inverse)).toHaveLength(0);
  });

  it('scores a barely distinct head below a prominent one with the same shoulders', () => {
    const [weak] = detect([105, 100, 107.5, 100, 105], inverse);
    const [strong] = detect([105, 100, 112, 100, 105], inverse);
    expect(weak.confidence).toBeLessThan(strong.confidence);
    expect(strong.confidence).toBe(1);
  });

  it('scores uneven shoulders below level ones', () => {
    const [uneven] = detect([103, 100, 112, 100, 106], inverse);
    const [level] = detect([105, 100, 112, 100, 105], inverse);
    expect(uneven.confidence).toBeLessThan(level.confidence);
  });

  it('falls back to the price band when there is no ATR yet', () => {
    expect(detect([109, 100, 110, 100, 109], inverse, 0)).toHaveLength(0);
    expect(detect([105, 100, 110, 100, 105], inverse, 0)).toHaveLength(1);
  });
});
