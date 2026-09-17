import { findLevels } from '../../compression/levels.js';
import type { DetailedLevelsSummary } from '../../compression/types.js';
import type { AnalysisId, AnalysisRecord } from '../../domain/analysis/model.js';
import type { DatasetId, Timeframe } from '../../domain/dataset/model.js';
import { ApplicationError } from '../errors.js';
import type { CurrentAnalysisArtifactPort } from '../ports/currentAnalysisArtifact.js';
import type { DatasetRepository } from '../ports/datasetRepository.js';

export interface FindLevelsResult {
  analysisId: AnalysisId;
  datasetId: DatasetId;
  symbol: string;
  timeframe: Timeframe;
  levels: DetailedLevelsSummary;
}

/** Compute detailed levels from the exact dataset bound to one stable analysis artifact. */
export class FindLevelsUseCase {
  constructor(
    private readonly analyses: CurrentAnalysisArtifactPort,
    private readonly datasets: DatasetRepository,
  ) {}

  async execute(): Promise<FindLevelsResult> {
    let artifact: AnalysisRecord;
    try {
      artifact = await this.analyses.resolve();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no candle data loaded/i.test(message)) {
        throw new ApplicationError('SESSION_NOT_LOADED', message, {
          recovery: {
            action: 'load_dataset',
            instruction: 'Call romaco_load_candles or romaco_setup_chart before finding levels.',
          },
          cause: error,
        });
      }
      throw error;
    }

    const dataset = await this.datasets.get(artifact.datasetId);
    if (!dataset) {
      throw new ApplicationError(
        'DATASET_NOT_FOUND',
        `Dataset ${artifact.datasetId} for analysis ${artifact.analysisId} was not found.`,
        {
          recovery: {
            action: 'load_dataset',
            instruction: 'Reload the dataset and request levels again.',
          },
        },
      );
    }

    return {
      analysisId: artifact.analysisId,
      datasetId: artifact.datasetId,
      symbol: dataset.symbol,
      timeframe: dataset.timeframe,
      levels: findLevels([...dataset.candles], { withDetail: true }),
    };
  }
}
