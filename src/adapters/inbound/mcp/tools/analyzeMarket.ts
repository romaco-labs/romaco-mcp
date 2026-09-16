import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AnalyzeMarketUseCase } from '../../../../application/use-cases/analyzeMarket.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import { analyzeMarketDataSchema } from '../outputSchemas.js';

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
        'Run deterministic technical analysis on the active identified dataset. ' +
        'Returns trend, price action, support/resistance, momentum, volatility, and detected patterns ' +
        'with stable analysisId and datasetId provenance. Call romaco_load_candles first. ' +
        'Computed locally; configured credentials never authorize remote candle egress.',
      inputSchema: z.object({}),
      dataSchema: analyzeMarketDataSchema,
    },
    async () => {
      const result = await useCase.execute();
      return {
        data: {
          analysisId: result.analysisId,
          datasetId: result.datasetId,
          engine: result.engine,
          degradedFrom: result.degradedFrom,
          summary: result.summary,
        },
        // Preserve legacy JSON MarketSummary text for existing clients.
        summary: JSON.stringify(result.summary, null, 2),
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
