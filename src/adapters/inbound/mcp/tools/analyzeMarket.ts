import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AnalyzeMarketUseCase } from '../../../../application/use-cases/analyzeMarket.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import { analyzeMarketDataSchema, describeDataset } from '../outputSchemas.js';

export function registerAnalyzeMarket(
  server: McpServer,
  useCase: AnalyzeMarketUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_analyze_market',
    {
      description:
        'Run deterministic technical analysis. Pass datasetId from romaco_load_candles ' +
        'to analyze that exact dataset, including after another client changes the active dataset. ' +
        'Returns trend, price action, support/resistance, momentum, volatility, and detected patterns ' +
        'with stable analysisId and datasetId provenance. Call romaco_load_candles first. ' +
        'Computed locally; configured credentials never authorize remote candle egress.',
      inputSchema: z.object({
        datasetId: z.string().trim().min(1).optional().describe('Exact dataset handle. Omit to analyze the active dataset.'),
      }),
      dataSchema: analyzeMarketDataSchema,
    },
    async ({ datasetId }) => {
      const result = await useCase.execute(datasetId);
      const dataset = describeDataset(result.dataset);
      return {
        data: {
          analysisId: result.analysisId,
          datasetId: dataset.datasetId,
          dataset,
          engine: 'local' as const,
          degradedFrom: null,
          summary: result.summary,
        },
        // Preserve legacy JSON MarketSummary text for existing clients.
        summary: JSON.stringify(result.summary, null, 2),
        context: {
          analysisId: result.analysisId,
          datasetId: dataset.datasetId,
          symbol: dataset.symbol,
          timeframe: dataset.timeframe,
        },
      };
    },
    options,
  );
}
