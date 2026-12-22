import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('draw pattern hexagonal boundary', () => {
  it('keeps application workflow free of process-global bridge and session modules', () => {
    const source = readFileSync('src/application/use-cases/drawPattern.ts', 'utf8');
    expect(source).not.toMatch(/from ['"].*\/(bridge|session|chartState)\.js['"]/);
    expect(source).not.toContain('/tools/');
  });

  it('keeps the legacy tool path as a side-effect-free compatibility export', () => {
    const source = readFileSync('src/tools/draw_pattern.ts', 'utf8').trim();
    expect(source).toBe(
      "export { registerDrawPattern } from '../adapters/inbound/mcp/tools/drawPattern.js';",
    );
  });
});
