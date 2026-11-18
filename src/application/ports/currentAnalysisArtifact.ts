import type { AnalysisRecord } from '../../domain/analysis/model.js';

export interface CurrentAnalysisArtifactPort {
  resolve(): Promise<AnalysisRecord>;
}
