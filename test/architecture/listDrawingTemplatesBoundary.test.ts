import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('drawing template discovery hexagonal boundary', () => {
  it('keeps application workflow free of legacy data and tool imports', () => {
    const source = readFileSync('src/application/use-cases/listDrawingTemplates.ts', 'utf8');
    expect(source).not.toContain('/data/');
    expect(source).not.toContain('/tools/');
  });

  it('keeps legacy tool path as side-effect-free compatibility export', () => {
    const source = readFileSync('src/tools/list_templates.ts', 'utf8').trim();
    expect(source).toBe(
      "export { registerListTemplates } from '../adapters/inbound/mcp/tools/listDrawingTemplates.js';",
    );
  });
});
