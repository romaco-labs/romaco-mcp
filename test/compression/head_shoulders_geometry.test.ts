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

  it('rejects a lone spike whose shoulders barely leave the neckline', () => {
    expect(detect([100.45, 100.05, 112.05, 100.05, 100.45], inverse, 0.68)).toHaveLength(0);
    // Clear of the noise in price terms, yet under 3 % of the height of the figure.
    expect(detect([101.7, 100, 160.1, 100, 101.7], inverse, 3.2)).toHaveLength(0);
  });

  it('anchors the neckline on the deepest swing between the peaks, not the first one', () => {
    const swing = (index: number, price: number, high: boolean) => ({
      index, ts: 1_700_000_000 + index * 3_600,
      price: inverse ? 200 - price : price,
      kind: high !== inverse ? 'high' : 'low',
    }) as Swing;
    const [hit] = detectHeadShoulders([
      swing(0, 105, true), swing(5, 104, false), swing(10, 95, false), swing(15, 110, true),
      swing(20, 104, false), swing(25, 96, false), swing(30, 105, true),
    ], ATR);
    const price = (role: string) => hit.points.find((point) => point.role === role)!.price;
    expect([price('neckline_left'), price('neckline_right')]).toEqual(inverse ? [105, 104] : [95, 96]);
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

  it('applies the same level rule when prices are negative', () => {
    const shift = (prices: number[]) => formation(prices as [number, number, number, number, number], inverse)
      .map((s) => ({ ...s, price: s.price - 300 }));
    expect(detectHeadShoulders(shift([109, 100, 110, 100, 109]), ATR)).toHaveLength(0);
    expect(detectHeadShoulders(shift([105, 100, 110, 100, 105]), ATR)).toHaveLength(1);
    expect(detectHeadShoulders(shift([290, 250, 310, 250, 262]), ATR)).toHaveLength(0);
  });

  it('falls back to the price band when there is no ATR yet', () => {
    expect(detect([109, 100, 110, 100, 109], inverse, 0)).toHaveLength(0);
    expect(detect([105, 100, 110, 100, 105], inverse, 0)).toHaveLength(1);
  });
});
