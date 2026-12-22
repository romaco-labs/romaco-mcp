import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('visible candles hexagonal boundary', () => {
  it('keeps application workflow free of bridge and tool globals', () => {
    const source = readFileSync('src/application/use-cases/getVisibleCandles.ts', 'utf8');
    expect(source).not.toMatch(/from ['"].*\/(bridge|session|chartState)\.js['"]/);
    expect(source).not.toContain('/tools/');
  });

  it('keeps legacy tool path as side-effect-free compatibility export', () => {
    const source = readFileSync('src/tools/get_visible_candles.ts', 'utf8').trim();
    expect(source).toBe(
      "export { registerGetVisibleCandles } from '../adapters/inbound/mcp/tools/getVisibleCandles.js';",
    );
  });
});
