import { describe, expect, it } from 'vitest';
import { createAnalysisId } from '../../src/domain/analysis/model.js';
import {
  createChartId,
  isChartIdentityV2,
  requireChartIdentityV2,
  sameChartIdentityV2,
} from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';

describe('domain identities', () => {
  it('normalizes non-empty ids', () => {
    expect(createDatasetId(' dataset_a ')).toBe('dataset_a');
    expect(createAnalysisId(' analysis_a ')).toBe('analysis_a');
    expect(createChartId(' chart_a ')).toBe('chart_a');
  });

  it('rejects blank ids', () => {
    expect(() => createDatasetId('  ')).toThrow(/DatasetId/);
    expect(() => createAnalysisId('')).toThrow(/AnalysisId/);
    expect(() => createChartId('\n')).toThrow(/ChartId/);
  });

  it('requires exact chart, symbol, timeframe, and dataset identity for v2 writes', () => {
    const complete = {
      chartId: createChartId('chart-a'),
      symbol: 'AAPL',
      timeframe: '1h' as const,
      datasetId: createDatasetId('dataset-a'),
    };

    expect(isChartIdentityV2(complete)).toBe(true);
    expect(requireChartIdentityV2(complete)).toBe(complete);
    expect(() => requireChartIdentityV2({ ...complete, datasetId: undefined })).toThrow(/datasetId/i);
    expect(() => requireChartIdentityV2({ ...complete, symbol: undefined })).toThrow(/symbol/i);
    expect(() => requireChartIdentityV2({ ...complete, timeframe: undefined })).toThrow(/timeframe/i);
  });

  it('compares every v2 identity dimension', () => {
    const identity = {
      chartId: createChartId('chart-a'),
      symbol: 'AAPL',
      timeframe: '1h' as const,
      datasetId: createDatasetId('dataset-a'),
    };

    expect(sameChartIdentityV2(identity, { ...identity })).toBe(true);
    expect(sameChartIdentityV2(identity, { ...identity, chartId: createChartId('chart-b') })).toBe(false);
    expect(sameChartIdentityV2(identity, { ...identity, symbol: 'MSFT' })).toBe(false);
    expect(sameChartIdentityV2(identity, { ...identity, timeframe: '4h' })).toBe(false);
    expect(sameChartIdentityV2(identity, { ...identity, datasetId: createDatasetId('dataset-b') })).toBe(false);
  });
});
