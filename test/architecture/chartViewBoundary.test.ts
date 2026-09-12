import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('chart view hexagonal boundary', () => {
  it('keeps application workflow free of process-global bridge modules', () => {
    const source = readFileSync('src/application/use-cases/chartView.ts', 'utf8');
    expect(source).not.toMatch(/from ['"].*\/(bridge|session|chartState)\.js['"]/);
    expect(source).not.toContain('/tools/');
  });

  it('keeps legacy tool path as side-effect-free compatibility export', () => {
    const source = readFileSync('src/tools/set_zoom.ts', 'utf8').trim();
    expect(source).toBe(
      "export { registerSetZoom } from '../adapters/inbound/mcp/tools/chartView.js';",
    );
    const timestampSource = readFileSync('src/tools/go_to_timestamp.ts', 'utf8').trim();
    expect(timestampSource).toBe(
      "export { registerGoToTimestamp } from '../adapters/inbound/mcp/tools/chartView.js';",
    );
  });
});
