import { randomUUID } from 'node:crypto';
import type { DatasetRepository } from '../../../application/ports/datasetRepository.js';
import {
  createDatasetId,
  type DatasetDraft,
  type DatasetId,
  type DatasetRecord,
} from '../../../domain/dataset/model.js';

export type RepositoryIdFactory = () => string;

export class InMemoryDatasetRepository implements DatasetRepository {
  private readonly records = new Map<DatasetId, DatasetRecord>();
  private activeId: DatasetId | null = null;

  constructor(private readonly createId: RepositoryIdFactory = randomUUID) {}

  async save(draft: DatasetDraft): Promise<DatasetRecord> {
    const datasetId = draft.datasetId ?? createDatasetId(`dataset_${this.createId()}`);
    const existing = this.records.get(datasetId);
    if (existing) {
      const sameCandles = existing.candles.length === draft.candles.length
        && existing.candles.every((candle, index) => (
          JSON.stringify(candle) === JSON.stringify(draft.candles[index])
        ));
      if (
        existing.source !== draft.source
        || existing.symbol !== draft.symbol
        || existing.timeframe !== draft.timeframe
        || !sameCandles
      ) {
        throw new Error(`DatasetId ${datasetId} is already bound to different market data.`);
      }
      return existing;
    }
    const { datasetId: _requestedDatasetId, ...data } = draft;
    const record: DatasetRecord = Object.freeze({
      ...data,
      datasetId,
      candles: Object.freeze([...draft.candles]),
    });
    this.records.set(datasetId, record);
    return record;
  }

  async get(datasetId: DatasetId): Promise<DatasetRecord | null> {
    return this.records.get(datasetId) ?? null;
  }

  async getActive(): Promise<DatasetRecord | null> {
    return this.activeId ? this.records.get(this.activeId) ?? null : null;
  }

  async setActive(datasetId: DatasetId): Promise<void> {
    if (!this.records.has(datasetId)) {
      throw new Error(`Dataset ${datasetId} not found.`);
    }
    this.activeId = datasetId;
  }

  async clearActive(): Promise<void> {
    this.activeId = null;
  }

  async clear(): Promise<void> {
    this.records.clear();
    this.activeId = null;
  }
}
