import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('level discovery hexagonal boundary', () => {
  it('keeps application workflow independent from legacy session, tools, and adapters', () => {
    const source = readFileSync('src/application/use-cases/findLevels.ts', 'utf8');
    expect(source).not.toContain('/session');
    expect(source).not.toContain('/tools/');
    expect(source).not.toContain('/adapters/');
    expect(source).not.toContain('fetch(');
  });

  it('keeps MCP adapter free from process-global session state', () => {
    const source = readFileSync('src/adapters/inbound/mcp/tools/findLevels.ts', 'utf8');
    expect(source).not.toContain('/session');
    expect(source).not.toContain('fetch(');
  });

  it('keeps legacy tool path as side-effect-free compatibility export', () => {
    const source = readFileSync('src/tools/find_levels.ts', 'utf8').trim();
    expect(source).toBe(
      "export { registerFindLevels } from '../adapters/inbound/mcp/tools/findLevels.js';",
    );
  });
});
