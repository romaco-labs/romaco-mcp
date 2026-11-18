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

export class ListDrawingTemplatesUseCase {
  constructor(private readonly catalog: DrawingTemplateDiscoveryPort) {}

  execute(): ListDrawingTemplatesResult {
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
    return {
      catalogVersion: DRAWING_TEMPLATE_CATALOG_VERSION,
      count: templates.length,
      templates,
    };
  }
}
