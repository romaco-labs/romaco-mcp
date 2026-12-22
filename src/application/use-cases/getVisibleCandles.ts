import type { Candle } from '../../compression/types.js';
import {
  compressVisibleCandles,
  type CompressedVisibleCandles,
} from '../../compression/snapshot.js';
import type { ChartIdentity } from '../../domain/chart/model.js';
import { ApplicationError } from '../errors.js';
import type { ChartPort } from '../ports/chart.js';

export interface GetVisibleCandlesResult {
  identity: ChartIdentity;
  candles: readonly Candle[];
  summary: CompressedVisibleCandles;
}

export class GetVisibleCandlesUseCase {
  constructor(private readonly chart: ChartPort) {}

  async execute(): Promise<GetVisibleCandlesResult> {
    try {
      const context = await this.chart.getContext({ includeCandles: true });
      const candles = (context.visibleCandles ?? []).map((candle) => ({ ...candle }));
      return {
        identity: { ...context.identity },
        candles,
        summary: compressVisibleCandles(candles),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const disconnected = /no chart|not connected|disconnected|wait for mcpbridge/i.test(message);
      throw new ApplicationError(
        disconnected ? 'CHART_NOT_CONNECTED' : 'CHART_NOT_READY',
        `romaco_get_visible_candles: ${message}`,
        {
          retryable: true,
          recovery: {
            action: 'connect_chart',
            instruction: 'Connect a chart with visible candles through McpBridge, then retry.',
          },
          cause: error,
        },
      );
    }
  }
}
