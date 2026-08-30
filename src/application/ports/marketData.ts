import type { Candle } from '../../compression/types.js';
import type {
  DatasetDraft,
  DatasetId,
  MarketDataSource,
  Timeframe,
} from '../../domain/dataset/model.js';

export interface LoadMarketDataRequest {
  /** Optional identity coordinated with chart host before any live write. */
  datasetId?: DatasetId;
  source: MarketDataSource;
  symbol: string;
  timeframe: Timeframe;
  lookback?: number;
  rawCandles?: readonly Candle[];
}

export interface MarketDataPort {
  load(request: LoadMarketDataRequest): Promise<DatasetDraft>;
}
