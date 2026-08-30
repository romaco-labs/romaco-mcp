import { bridge } from '../bridge.js';
import {
  mapChartCapabilities,
  mapChartIdentity,
} from '../adapters/outbound/chart/mapChartContext.js';
import {
  requireChartIdentityV2,
  type ChartIdentity,
  type ChartIdentityV2,
} from '../domain/chart/model.js';
import type { BridgeExpectedIdentity } from '../types.js';

/** Read and require complete live identity before a legacy tool mutates chart state. */
export async function requireLiveChartIdentity(): Promise<ChartIdentityV2> {
  const chartId = bridge.chartId;
  if (!chartId) throw new Error('No chart identity announced. Wait for McpBridge ready.');
  const announced = bridge.binding;
  if (!announced) throw new Error('Chart mutation requires authenticated state v2 pairing.');
  const raw = await bridge.getContext(false);
  if (mapChartCapabilities(raw)?.chartStateVersion !== 2) {
    throw new Error('Chart host lacks required chartStateVersion:2 capability.');
  }
  const identity = mapChartIdentity(chartId, raw);
  const exact = requireChartIdentityV2(identity, 'Live chart identity');
  const paired = requireChartIdentityV2(
    mapChartIdentity(announced.chartId, announced),
    'Paired chart identity',
  );
  if (
    exact.chartId !== paired.chartId
    || exact.symbol !== paired.symbol
    || exact.timeframe !== paired.timeframe
    || exact.datasetId !== paired.datasetId
  ) {
    throw new Error('Live chart identity differs from paired ready identity.');
  }
  return exact;
}

export function toBridgeExpectedIdentity(identity: ChartIdentity): BridgeExpectedIdentity {
  const exact = requireChartIdentityV2(identity, 'Live chart identity');
  return {
    chartId: exact.chartId,
    symbol: exact.symbol,
    resolution: exact.timeframe,
    datasetId: exact.datasetId,
  };
}
