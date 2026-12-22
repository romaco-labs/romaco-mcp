import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ChartViewUseCase } from '../../../../application/use-cases/chartView.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import {
  goToTimestampDataSchema,
  resetViewDataSchema,
  setZoomDataSchema,
} from '../outputSchemas.js';

export function registerSetZoom(
  server: McpServer,
  useCase: ChartViewUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_set_zoom',
    {
      description:
        'Zoom the chart in or out. Each call zooms by the given factor (default 1.5x). ' +
        'Call multiple times for more zoom. Use romaco_reset_view to return to default fit.',
      inputSchema: z.object({
        direction: z.enum(['in', 'out']).describe(
          '"in" = fewer candles in detail, "out" = more candles visible',
        ),
        factor: z.number().finite().min(1.05).max(5).optional().describe(
          'Zoom multiplier (default 1.5). Higher = more zoom per call.',
        ),
      }),
      dataSchema: setZoomDataSchema,
    },
    async (input) => {
      const result = await useCase.zoom(input);
      return {
        data: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
          direction: result.direction,
          factor: result.factor,
          zoomLevel: result.zoomLevel,
        },
        summary: `Zoomed ${result.direction}`,
        context: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
        },
      };
    },
    options,
  );

  registerCatalogContractTool(
    server,
    'romaco_reset_view',
    {
      description:
        'Reset the chart view to auto-fit all available data. ' +
        'Use after zooming or panning to return to the default overview.',
      inputSchema: z.object({}),
      dataSchema: resetViewDataSchema,
    },
    async () => {
      const result = await useCase.reset();
      return {
        data: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
          reset: true as const,
          zoomLevel: result.zoomLevel,
        },
        summary: 'View reset to auto-fit',
        context: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
        },
      };
    },
    options,
  );
}

export function registerGoToTimestamp(
  server: McpServer,
  useCase: ChartViewUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_go_to_timestamp',
    {
      description:
        'Move the chart viewport (or replay cursor if in replay mode) to a specific timestamp. ' +
        'Use this to revisit historical setups or scrub through past patterns. Timestamp is in milliseconds.',
      inputSchema: z.object({
        timestamp: z.number().finite().describe('Target timestamp in milliseconds.'),
      }),
      dataSchema: goToTimestampDataSchema,
    },
    async ({ timestamp }) => {
      const result = await useCase.goToTimestamp(timestamp);
      return {
        data: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
          targetTimestamp: result.targetTimestamp,
          actualTimestamp: result.actualTimestamp,
          mode: result.mode,
        },
        summary: `Chart moved to timestamp ${timestamp} (${JSON.stringify(result.hostData)})`,
        context: {
          chartId: result.identity.chartId,
          symbol: result.identity.symbol,
          timeframe: result.identity.timeframe,
          datasetId: result.identity.datasetId,
        },
      };
    },
    options,
  );
}
