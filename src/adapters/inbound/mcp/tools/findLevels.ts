import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { FindLevelsUseCase } from '../../../../application/use-cases/findLevels.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import { findLevelsDataSchema } from '../outputSchemas.js';

export function registerFindLevels(
  server: McpServer,
  useCase: FindLevelsUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_find_levels',
    {
      description:
        'Find deterministic support and resistance for the active identified dataset using swing clustering ' +
        'and Volume Profile. Returns up to three levels per side with touch count, strength, and last-test ' +
        'timestamp, plus POC, VAH, and VAL. Call romaco_load_candles first.',
      inputSchema: z.object({}),
      dataSchema: findLevelsDataSchema,
    },
    async () => {
      const result = await useCase.execute();
      return {
        data: {
          analysisId: result.analysisId,
          datasetId: result.datasetId,
          levels: result.levels,
        },
        // Preserve legacy JSON LevelsSummary text for existing clients.
        summary: JSON.stringify(result.levels, null, 2),
        context: {
          analysisId: result.analysisId,
          datasetId: result.datasetId,
          symbol: result.symbol,
          timeframe: result.timeframe,
        },
      };
    },
    options,
  );
}
