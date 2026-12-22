import type { MarketSummary } from '../../compression/types.js';
import type { AnalysisId, AnalysisRecord } from '../../domain/analysis/model.js';
import { createDatasetId, type DatasetRecord } from '../../domain/dataset/model.js';
import { ApplicationError } from '../errors.js';
import type { DatasetRepository } from '../ports/datasetRepository.js';
import { researchStudy, type ResearchStudyRequest } from './researchStudy.js';

export interface CurrentAnalysisArtifactSource {
  resolve(): Promise<AnalysisRecord>;
  resolveForDataset(datasetId: string): Promise<AnalysisRecord>;
}

export interface AnalyzeMarketResult {
  analysisId: AnalysisId;
  dataset: DatasetRecord;
  summary: MarketSummary;
  research?: ReturnType<typeof researchStudy>;
}

/** Resolve one stable analysis artifact and its exact dataset provenance. */
export class AnalyzeMarketUseCase {
  constructor(
    private readonly analyses: CurrentAnalysisArtifactSource,
    private readonly datasets: Pick<DatasetRepository, 'get'>,
  ) {}

  async execute(datasetId?: string, research?: ResearchStudyRequest): Promise<AnalyzeMarketResult> {
    if (datasetId !== undefined) {
      const dataset = await this.requireDataset(datasetId);
      const artifact = await this.analyses.resolveForDataset(dataset.datasetId);
      return this.format(artifact, dataset, research);
    }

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

    const dataset = await this.requireDataset(artifact.datasetId);
    return this.format(artifact, dataset, research);
  }

  private async format(artifact: AnalysisRecord, dataset: DatasetRecord, research?: ResearchStudyRequest): Promise<AnalyzeMarketResult> {
    const reference = research?.kind === 'comparison' ? await this.requireDataset(research.referenceDatasetId) : undefined;
    return {
      analysisId: artifact.analysisId,
      dataset,
      summary: artifact.summary,
      ...(research === undefined ? {} : { research: researchStudy(dataset, research, reference) }),
    };
  }

  private async requireDataset(datasetId: string): Promise<DatasetRecord> {
    const dataset = await this.datasets.get(createDatasetId(datasetId));
    if (!dataset) {
      throw new ApplicationError(
        'DATASET_NOT_FOUND',
        `Dataset ${datasetId} was not found.`,
        {
          recovery: {
            action: 'load_dataset',
            instruction: 'Reload the dataset and request analysis again.',
          },
        },
      );
    }

    return dataset;
  }
}
