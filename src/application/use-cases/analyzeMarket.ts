import type { MarketSummary } from '../../compression/types.js';
import type { AnalysisId, AnalysisRecord } from '../../domain/analysis/model.js';
import type { DatasetId, Timeframe } from '../../domain/dataset/model.js';
import { ApplicationError } from '../errors.js';
import type { DatasetRepository } from '../ports/datasetRepository.js';

export interface CurrentAnalysisArtifactSource {
  resolve(): Promise<AnalysisRecord>;
}

export interface AnalyzeMarketResult {
  analysisId: AnalysisId;
  datasetId: DatasetId;
  symbol: string;
  timeframe: Timeframe;
  engine: 'local';
  degradedFrom: null;
  summary: MarketSummary;
}

/** Resolve one stable analysis artifact and its exact dataset provenance. */
export class AnalyzeMarketUseCase {
  constructor(
    private readonly analyses: CurrentAnalysisArtifactSource,
    private readonly datasets: DatasetRepository,
  ) {}

  async execute(): Promise<AnalyzeMarketResult> {
    let artifact: AnalysisRecord;
    try {
      artifact = await this.analyses.resolve();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/no candle data loaded/i.test(message)) {
        throw new ApplicationError('SESSION_NOT_LOADED', message, {
          recovery: {
            action: 'load_dataset',
            instruction: 'Call romaco_load_candles or romaco_setup_chart before analysis.',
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
            instruction: 'Reload the dataset and request analysis again.',
          },
        },
      );
    }

    return {
      analysisId: artifact.analysisId,
      datasetId: artifact.datasetId,
      symbol: dataset.symbol,
      timeframe: dataset.timeframe,
      engine: 'local',
      degradedFrom: null,
      summary: artifact.summary,
    };
  }
}
