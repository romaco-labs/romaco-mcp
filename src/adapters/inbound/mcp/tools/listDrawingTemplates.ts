import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ListDrawingTemplatesUseCase } from '../../../../application/use-cases/listDrawingTemplates.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import { listDrawingTemplatesDataSchema } from '../outputSchemas.js';

export function registerListTemplates(
  server: McpServer,
  useCase: ListDrawingTemplatesUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_list_templates',
    {
      description:
        'List every drawing template available in romaco-charts, with category and required point count. ' +
        'Use this BEFORE romaco_add_drawing to choose a valid drawingType and know how many anchor points it expects.',
      inputSchema: z.object({}),
      dataSchema: listDrawingTemplatesDataSchema,
    },
    async () => {
      const result = useCase.execute();
      const templates = result.templates.map((template) => ({
        name: template.name,
        category: template.category,
        points: template.pointCount,
        description: template.description,
      }));
      return {
        data: {
          count: result.count,
          catalogVersion: result.catalogVersion,
          templates,
        },
        summary: JSON.stringify(templates, null, 2),
      };
    },
    options,
  );
}
