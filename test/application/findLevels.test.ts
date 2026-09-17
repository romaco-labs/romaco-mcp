import { describe, expect, it, vi } from 'vitest';
import { FindLevelsUseCase } from '../../src/application/use-cases/findLevels.js';
import { ApplicationError } from '../../src/application/errors.js';
import { analyzeSession } from '../../src/compression/analyze.js';
import { createAnalysisId } from '../../src/domain/analysis/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';
import { doubleTopCandles } from '../compression/fixtures.js';

const candles = doubleTopCandles();
const dataset = {
  datasetId: createDatasetId('dataset_levels'),
  source: 'raw' as const,
  symbol: 'LEVELS',
  timeframe: '1h' as const,
  candles,
  fetchedAt: 1,
};
const artifact = {
  analysisId: createAnalysisId('analysis_levels'),
  datasetId: dataset.datasetId,
  provider: 'local' as const,
  ...analyzeSession(candles),
  schemaVersion: 'thesis-v1',
  createdAt: 2,
};

describe('FindLevelsUseCase', () => {
  it('returns detailed levels bound to stable analysis and dataset identities', async () => {
    const resolve = vi.fn(async () => artifact);
    const get = vi.fn(async () => dataset);

    const result = await new FindLevelsUseCase({ resolve }, { get } as never).execute();
    const details = [
      ...(result.levels.detail?.support ?? []),
      ...(result.levels.detail?.resistance ?? []),
    ];

    expect(result).toMatchObject({
      analysisId: artifact.analysisId,
      datasetId: dataset.datasetId,
      symbol: 'LEVELS',
      timeframe: '1h',
      levels: {
        support: expect.any(Array),
        resistance: expect.any(Array),
        poc: expect.any(Number),
        vah: expect.any(Number),
        val: expect.any(Number),
        detail: { support: expect.any(Array), resistance: expect.any(Array) },
      },
    });
    expect(details.length).toBe(result.levels.support.length + result.levels.resistance.length);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(dataset.datasetId);
  });

  it('maps missing active candles to actionable session error', async () => {
    const useCase = new FindLevelsUseCase(
      { resolve: async () => { throw new Error('No candle data loaded. Call romaco_load_candles first.'); } },
      { get: vi.fn() } as never,
    );

    await expect(useCase.execute()).rejects.toMatchObject({
      code: 'SESSION_NOT_LOADED',
      recovery: { action: 'load_dataset' },
    } satisfies Partial<ApplicationError>);
  });

  it('fails closed when artifact dataset provenance disappeared', async () => {
    const useCase = new FindLevelsUseCase(
      { resolve: async () => artifact },
      { get: async () => null } as never,
    );

    await expect(useCase.execute()).rejects.toMatchObject({
      code: 'DATASET_NOT_FOUND',
      recovery: { action: 'load_dataset' },
    } satisfies Partial<ApplicationError>);
  });
});
