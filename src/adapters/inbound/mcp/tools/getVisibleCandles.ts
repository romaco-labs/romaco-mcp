import { VIEWPORT_STUDIES } from '../../../../application/visibleStudy.js';
import { prepareVisibleStudy } from '../../../../application/use-cases/visibleChartStudy.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { GetVisibleCandlesUseCase } from '../../../../application/use-cases/getVisibleCandles.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import type { RegisterContractToolOptions } from '../contracts.js';
import { getVisibleCandlesDataSchema } from '../outputSchemas.js';

export function registerGetVisibleCandles(
  server: McpServer,
  useCase: GetVisibleCandlesUseCase,
  options: RegisterContractToolOptions = {},
): void {
  registerCatalogContractTool(
    server,
    'romaco_get_visible_candles',
    {
      description:
        'Summarize the OHLCV candles currently visible in the chart viewport: count, first/last candle, OHLC range, volume stats, percent change, ATR approximation. ' +
        'The default summary without a study is under 1 KB. Set acknowledgeHighTokenCost:true to receive the raw OHLCV array (≈70 KB for a 360-candle viewport). ' +
        'Only opt in to the raw array when the user explicitly asked for raw candles (e.g. for custom indicator math). For visible technical analysis, specify study. The result contains chart-derived geometry and a proposalId when evidence and full identity are available. ' +
        'For head_shoulders and cup_handle, report study.asOf in study.timestampUnit. Equality with lastBarTimestamp means the formation qualified on the last displayed bar. ' +
        'An earlier asOf marks a historical match within the viewport. The formation and its drawing points use observed prices. Review geometry and request explicit approval through romaco_draw_pattern.viewport.',
      inputSchema: z.object({
        study: z.enum(VIEWPORT_STUDIES).optional(),
        acknowledgeHighTokenCost: z.literal(true).optional().describe(
          'WARNING: setting this true returns the raw OHLCV array (≈70 KB at 360 candles, scales linearly). ' +
          'Only opt in when the USER has explicitly asked for raw candles and accepts the token cost. ' +
          'Default (omit) returns a compressed range summary.',
        ),
      }),
      dataSchema: getVisibleCandlesDataSchema,
    },
    async ({ acknowledgeHighTokenCost, study }) => {
      const result = await useCase.execute();
      const full = acknowledgeHighTokenCost === true;
      const candles = full ? [...result.candles] : result.summary;
      const data = getVisibleCandlesDataSchema.parse({
        format: full ? 'full' : 'concise',
        chartId: result.identity.chartId,
        identity: result.identity,
        candles,
        ...(study ? { study: await prepareVisibleStudy(result, study) } : {}),
      });
      return {
        data,
        summary: JSON.stringify(data.study ?? candles, null, 2),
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
