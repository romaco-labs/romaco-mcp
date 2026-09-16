import { describe, expect, it, vi } from 'vitest';
import { AnalyzeMarketUseCase } from '../../src/application/use-cases/analyzeMarket.js';
import { ApplicationError } from '../../src/application/errors.js';
import { analyzeSession } from '../../src/compression/analyze.js';
import { createAnalysisId } from '../../src/domain/analysis/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';
import { uptrendCandles } from '../compression/fixtures.js';

const candles = uptrendCandles(120, 100, 0.4);
const dataset = {
  datasetId: createDatasetId('dataset_aapl'),
  source: 'raw' as const,
  symbol: 'AAPL',
  timeframe: '1h' as const,
  candles,
  fetchedAt: 1,
};
const artifact = {
  analysisId: createAnalysisId('analysis_aapl'),
  datasetId: dataset.datasetId,
  provider: 'local' as const,
  ...analyzeSession(candles),
  schemaVersion: 'thesis-v1',
  createdAt: 2,
};

describe('AnalyzeMarketUseCase', () => {
  it('returns stable artifact and exact dataset provenance without recomputing analysis', async () => {
    const resolve = vi.fn(async () => artifact);
    const get = vi.fn(async () => dataset);

    const result = await new AnalyzeMarketUseCase({ resolve }, { get } as never).execute();

    expect(result).toEqual({
      analysisId: artifact.analysisId,
      datasetId: dataset.datasetId,
      symbol: 'AAPL',
      timeframe: '1h',
      engine: 'local',
      degradedFrom: null,
      summary: artifact.summary,
    });
    expect(result.summary).toBe(artifact.summary);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(dataset.datasetId);
  });

  it('maps missing active candles to actionable session error', async () => {
    const useCase = new AnalyzeMarketUseCase(
      { resolve: async () => { throw new Error('No candle data loaded. Call romaco_load_candles first.'); } },
      { get: vi.fn() } as never,
    );

    await expect(useCase.execute()).rejects.toMatchObject({
      code: 'SESSION_NOT_LOADED',
      recovery: { action: 'load_dataset' },
    } satisfies Partial<ApplicationError>);
  });

  it('fails closed when artifact dataset provenance disappeared', async () => {
    const useCase = new AnalyzeMarketUseCase(
      { resolve: async () => artifact },
      { get: async () => null } as never,
    );

    await expect(useCase.execute()).rejects.toMatchObject({
      code: 'DATASET_NOT_FOUND',
      recovery: { action: 'load_dataset' },
    } satisfies Partial<ApplicationError>);
  });
});
