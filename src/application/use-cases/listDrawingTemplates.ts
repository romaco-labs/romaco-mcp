import { ApplicationError } from '../errors.js';
import type {
  DrawingTemplateDescriptor,
  DrawingTemplateDiscoveryPort,
} from '../ports/drawingTemplateCatalog.js';

export const DRAWING_TEMPLATE_CATALOG_VERSION = 'drawing-templates-v1';

export interface ListDrawingTemplatesResult {
  catalogVersion: typeof DRAWING_TEMPLATE_CATALOG_VERSION;
  count: number;
  templates: readonly DrawingTemplateDescriptor[];
}

interface ListDrawingTemplatesFilter {
  category?: string;
  query?: string;
}

export class ListDrawingTemplatesUseCase {
  constructor(private readonly catalog: DrawingTemplateDiscoveryPort) {}

  execute(filter: ListDrawingTemplatesFilter = {}): ListDrawingTemplatesResult {
    const templates = this.catalog.list().map((template) => ({ ...template }));
    const names = new Set<string>();
    for (const template of templates) {
      const normalized = template.name.trim().toLowerCase();
      if (
        !normalized
        || names.has(normalized)
        || !template.category.trim()
        || !template.description.trim()
        || (template.pointCount !== null
          && (!Number.isInteger(template.pointCount) || template.pointCount <= 0))
      ) {
        throw new ApplicationError('INTERNAL', 'Drawing template catalog contains an invalid descriptor.');
      }
      names.add(normalized);
    }
    const category = filter.category?.trim().toLowerCase();
    const terms = filter.query?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const matches = templates.filter(template => {
      if (category && template.category.toLowerCase() !== category) return false;
      const words = template.name.replace(/([a-z])([A-Z])/g, '$1 $2');
      const searchable = `${template.name} ${words} ${template.category} ${template.description}`.toLowerCase();
      return terms.every(term => searchable.includes(term));
    });
    return {
      catalogVersion: DRAWING_TEMPLATE_CATALOG_VERSION,
      count: matches.length,
      templates: matches,
    };
  }
}
