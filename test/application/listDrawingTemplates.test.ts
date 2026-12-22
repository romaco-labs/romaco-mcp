import { describe, expect, it } from 'vitest';
import {
  DRAWING_TEMPLATE_CATALOG_VERSION,
  ListDrawingTemplatesUseCase,
} from '../../src/application/use-cases/listDrawingTemplates.js';

const catalog = {
  list: () => [
    { name: 'trendline', category: 'structure', pointCount: 2, description: 'Two-point line.' },
    { name: 'path', category: 'zones', pointCount: null, description: 'Variable path.' },
  ],
};

describe('ListDrawingTemplatesUseCase', () => {
  it('returns versioned cloned descriptors in catalog order', () => {
    const source = catalog.list();
    const result = new ListDrawingTemplatesUseCase({ list: () => source }).execute();

    expect(result).toEqual({
      catalogVersion: DRAWING_TEMPLATE_CATALOG_VERSION,
      count: 2,
      templates: source,
    });
    expect(result.templates).not.toBe(source);
    expect(result.templates[0]).not.toBe(source[0]);
  });

  it.each([
    { templates: [{ name: '', category: 'structure', pointCount: 2, description: 'bad' }] },
    { templates: [{ name: 'path', category: '', pointCount: null, description: 'bad' }] },
    { templates: [{ name: 'path', category: 'zones', pointCount: 0, description: 'bad' }] },
    { templates: [
      { name: 'Path', category: 'zones', pointCount: null, description: 'first' },
      { name: 'path', category: 'zones', pointCount: null, description: 'duplicate' },
    ] },
  ])('rejects invalid catalog snapshot $templates', ({ templates }) => {
    expect(() => new ListDrawingTemplatesUseCase({ list: () => templates }).execute())
      .toThrow(/invalid descriptor/i);
  });
});
