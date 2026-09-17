import { z } from 'zod';
import { PATTERN_KINDS } from '../../../compression/types.js';
import { DRAWING_TEMPLATE_CATALOG_VERSION } from '../../../application/use-cases/listDrawingTemplates.js';

export const TIMEFRAMES = [
  '1m', '2m', '5m', '15m', '30m',
  '1h', '2h', '4h',
  '1d', '5d', '1w', '1mo', '3mo',
] as const;

export const timeframeSchema = z.enum(TIMEFRAMES);

const thesisPointSchema = z.object({
  factor: z.string(),
  weight: z.number(),
  detail: z.string(),
}).strict();

export const tradeSetupSchema = z.object({
  entry: z.number(),
  stop: z.number(),
  target: z.number(),
  rr: z.number(),
  basis: z.string(),
}).strict();

export const tradeThesisSchema = z.object({
  bias: z.enum(['bullish', 'bearish', 'neutral']),
  verdict: z.enum(['long', 'short', 'stand_aside']),
  confidence: z.number().min(0).max(1),
  bull: z.array(thesisPointSchema),
  bear: z.array(thesisPointSchema),
  setup: tradeSetupSchema.nullable(),
  invalidation: z.object({ price: z.number(), reason: z.string() }).strict().nullable(),
  horizon: z.enum(['intraday', 'swing', 'position']),
  notes: z.array(z.string()),
}).strict();

export const patternPointSchema = z.object({
  ts: z.number(),
  price: z.number(),
  role: z.string(),
}).strict();

export const patternSchema = z.object({
  kind: z.enum(PATTERN_KINDS),
  confidence: z.number(),
  points: z.array(patternPointSchema),
  target_price: z.number().optional(),
  invalidation_price: z.number().optional(),
}).strict();

export const trimmedPatternSchema = z.object({
  kind: z.enum(PATTERN_KINDS),
  confidence: z.number(),
  target_price: z.number().optional(),
  invalidation_price: z.number().optional(),
  anchor_count: z.number().int().nonnegative(),
}).strict();

export const detectPatternsDataSchema = z.object({
  analysisId: z.string().min(1),
  datasetId: z.string().min(1),
  format: z.enum(['concise', 'full']),
  count: z.number().int().nonnegative(),
  patterns: z.array(z.union([trimmedPatternSchema, patternSchema])),
}).strict();

const levelDetailSchema = z.object({
  price: z.number().finite(),
  touches: z.number().int().nonnegative(),
  strength: z.number().finite().min(0).max(1),
  last_touch_ts: z.number().finite().nonnegative(),
}).strict();

const levelEvidenceSchema = z.object({
  support: z.array(levelDetailSchema),
  resistance: z.array(levelDetailSchema),
}).strict();

export const levelsSummarySchema = z.object({
  support: z.array(z.number().finite()),
  resistance: z.array(z.number().finite()),
  poc: z.number().finite(),
  vah: z.number().finite(),
  val: z.number().finite(),
  detail: levelEvidenceSchema.optional(),
}).strict();

export const detailedLevelsSummarySchema = levelsSummarySchema.extend({
  detail: levelEvidenceSchema,
}).strict();

export const marketSummarySchema = z.object({
  meta: z.object({
    candle_count: z.number(),
    timeframe_seconds: z.number().optional(),
    first_ts: z.number(),
    last_ts: z.number(),
    last_price: z.number(),
  }).strict(),
  trend: z.object({
    direction: z.enum(['up', 'down', 'sideways']),
    strength: z.number(),
    duration_candles: z.number(),
    slope_pct_per_candle: z.number(),
  }).strict(),
  plr: z.array(z.object({
    from_ts: z.number(),
    to_ts: z.number(),
    from_price: z.number(),
    to_price: z.number(),
    kind: z.enum(['impulse', 'correction', 'consolidation']),
    magnitude_pct: z.number(),
    candle_count: z.number(),
  }).strict()),
  levels: levelsSummarySchema,
  momentum: z.object({
    rsi: z.number(),
    rsi_state: z.enum(['overbought', 'oversold', 'neutral']),
    macd_cross: z.enum(['bullish', 'bearish', 'none']),
    macd_histogram: z.number(),
    divergences: z.object({
      count: z.number(),
      by_kind: z.record(z.number()),
      recent: z.array(z.object({
        kind: z.enum(['bullish', 'bearish', 'hidden_bullish', 'hidden_bearish']),
        indicator: z.enum(['rsi', 'macd']),
        ts: z.number(),
        price: z.number(),
      }).strict()),
    }).strict(),
  }).strict(),
  volatility: z.object({
    atr: z.number(),
    atr_pct: z.number(),
    bb_squeeze: z.boolean(),
    bb_width_pct: z.number(),
    state: z.enum(['expanding', 'contracting', 'stable']),
  }).strict(),
  patterns: z.array(patternSchema),
}).strict();

export const analyzeMarketDataSchema = z.object({
  analysisId: z.string().min(1),
  datasetId: z.string().min(1),
  engine: z.literal('local'),
  degradedFrom: z.literal('gateway').nullable(),
  summary: marketSummarySchema,
}).strict();

export const findLevelsDataSchema = z.object({
  analysisId: z.string().min(1),
  datasetId: z.string().min(1),
  levels: detailedLevelsSummarySchema,
}).strict();

export const datasetDescriptorSchema = z.object({
  datasetId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  source: z.enum(['yfinance', 'raw']),
  candleCount: z.number().int().nonnegative(),
  firstTimestamp: z.number().nullable(),
  lastTimestamp: z.number().nullable(),
  lastClose: z.number().nullable(),
  fetchedAt: z.number(),
}).strict();

export const positionSizeDataSchema = z.object({
  calculationId: z.string().min(1),
  side: z.enum(['long', 'short']),
  shares: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  entryPrice: z.number().finite(),
  stopLoss: z.number().finite(),
  stopDistance: z.number().finite(),
  positionValue: z.number().finite(),
  positionPctOfAccount: z.number().finite(),
  maxDollarRisk: z.number().finite(),
  actualDollarRisk: z.number().finite(),
  riskPctOfAccount: z.number().finite(),
  targetPrice: z.number().finite().optional(),
  riskRewardRatio: z.number().finite().optional(),
  grossRiskRewardRatio: z.number().finite().optional(),
  netRiskRewardRatio: z.number().finite().nullable().optional(),
  potentialProfit: z.number().finite().optional(),
  breakevenWinratePct: z.number().finite().optional(),
  netBreakevenWinratePct: z.number().finite().nullable().optional(),
}).strict();

export const loadDatasetDataSchema = z.object({
  dataset: datasetDescriptorSchema,
}).strict();

export const setupChartDataSchema = z.object({
  dataset: datasetDescriptorSchema,
  analysisId: z.string().min(1),
  provider: z.enum(['local', 'gateway']),
  analysis: marketSummarySchema,
  preset: z.object({
    name: z.string(),
    liveStatus: z.enum(['clean', 'disconnected', 'matched', 'identity_mismatch', 'unavailable']),
    chartId: z.string().nullable(),
    indicators: z.array(z.object({
      type: z.string(),
      params: z.array(z.number()).optional(),
      success: z.boolean(),
      resourceId: z.string().optional(),
      error: z.string().optional(),
    }).strict()),
  }).strict(),
  resourceIds: z.array(z.string()),
}).strict();

export const thesisDataSchema = z.object({
  analysisId: z.string().min(1),
  datasetId: z.string().min(1),
  provider: z.enum(['local', 'gateway']),
  thesis: tradeThesisSchema,
  disclaimer: z.string(),
}).strict();

export const batchThesisItemSchema = z.object({
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  analysisId: z.string().min(1),
  verdict: z.enum(['long', 'short', 'stand_aside']),
  confidence: z.number().min(0).max(1),
  score: z.number().finite(),
  setup: tradeSetupSchema.nullable(),
}).strict();

export const thesisBatchDataSchema = z.object({
  items: z.array(batchThesisItemSchema),
  top: batchThesisItemSchema,
  failures: z.array(z.object({
    symbol: z.string().min(1),
    code: z.literal('DATA_SOURCE_UNAVAILABLE'),
    message: z.string().min(1),
    recovery: z.object({
      action: z.literal('retry'),
      instruction: z.string().min(1),
    }).strict(),
  }).strict()),
  sessionDatasetId: z.string().min(1),
  disclaimer: z.string().min(1),
}).strict();

export const compressedChartContextSchema = z.object({
  identity: z.object({
    chartId: z.string().nullable(),
    symbol: z.string().nullable(),
    timeframe: z.string().nullable(),
    datasetId: z.string().nullable(),
  }).strict(),
  chartStateVersion: z.number().int().nullable(),
  writeReady: z.boolean(),
  lastPrice: z.number().nullable(),
  totalCandles: z.number(),
  visibleRange: z.object({
    startIndex: z.number(),
    endIndex: z.number(),
    startTimestamp: z.number().nullable(),
    endTimestamp: z.number().nullable(),
  }).strict(),
  panes: z.array(z.object({
    id: z.string(),
    alias: z.string(),
    indicatorNames: z.array(z.string()),
  }).strict()),
  indicatorCount: z.number(),
  drawingCount: z.number(),
  alertCount: z.number(),
  paperTradingActive: z.boolean(),
  zoomLevel: z.number().nullable(),
  renderBackend: z.string().nullable(),
  locale: z.string().nullable(),
  timezone: z.string().nullable(),
  chartDimensions: z.object({ width: z.number(), height: z.number() }).strict().nullable(),
}).strict();

export const chartContextDataSchema = z.object({
  format: z.literal('concise'),
  chartId: z.string().min(1),
  identity: z.object({
    chartId: z.string().min(1),
    symbol: z.string().optional(),
    timeframe: timeframeSchema.optional(),
    datasetId: z.string().optional(),
  }).strict(),
  context: compressedChartContextSchema,
}).strict();

const visibleCandleSchema = z.object({
  timestamp: z.number().finite(),
  open: z.number().finite(),
  high: z.number().finite(),
  low: z.number().finite(),
  close: z.number().finite(),
  volume: z.number().finite().nonnegative(),
}).strict();

const compressedVisibleCandlesSchema = z.object({
  count: z.number().int().nonnegative(),
  first_ts: z.number().finite().nullable(),
  last_ts: z.number().finite().nullable(),
  first_candle: visibleCandleSchema.nullable(),
  last_candle: visibleCandleSchema.nullable(),
  ohlc_range: z.object({
    minLow: z.number().finite(),
    maxHigh: z.number().finite(),
    openFirst: z.number().finite(),
    closeLast: z.number().finite(),
  }).strict().nullable(),
  volume: z.object({
    sum: z.number().finite().nonnegative(),
    avg: z.number().finite().nonnegative(),
    max: z.number().finite().nonnegative(),
  }).strict().nullable(),
  returns: z.object({
    pctChange: z.number().finite(),
    atrApprox: z.number().finite().nonnegative(),
  }).strict().nullable(),
}).strict();

export const getVisibleCandlesDataSchema = z.object({
  format: z.enum(['concise', 'full']),
  chartId: z.string().min(1),
  identity: z.object({
    chartId: z.string().min(1),
    symbol: z.string().optional(),
    timeframe: timeframeSchema.optional(),
    datasetId: z.string().optional(),
  }).strict(),
  candles: z.union([compressedVisibleCandlesSchema, z.array(visibleCandleSchema)]),
}).strict();

export const listDrawingTemplatesDataSchema = z.object({
  count: z.number().int().nonnegative(),
  catalogVersion: z.literal(DRAWING_TEMPLATE_CATALOG_VERSION),
  templates: z.array(z.object({
    name: z.string().min(1),
    category: z.string().min(1),
    points: z.number().int().positive().nullable(),
    description: z.string().min(1),
  }).strict()),
}).strict();

export const listPanesDataSchema = z.object({
  chartId: z.string().min(1),
  panes: z.array(z.record(z.unknown())),
}).strict();

export const snapshotDataSchema = z.object({
  format: z.enum(['png', 'jpeg']),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  byteLength: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

export const addIndicatorDataSchema = z.object({
  indicator: z.object({
    indicatorId: z.string().min(1).nullable(),
    type: z.string().min(1),
    params: z.array(z.number()),
  }).strict(),
  applied: z.literal(true),
}).strict();

export const addAlertDataSchema = z.object({
  alert: z.object({
    alertId: z.string().min(1),
    price: z.number().finite(),
    direction: z.enum(['above', 'below', 'cross']),
    note: z.string().optional(),
  }).strict(),
  applied: z.literal(true),
}).strict();

export const removeIndicatorDataSchema = z.object({
  indicatorId: z.string().min(1),
  type: z.string().min(1),
  params: z.array(z.number()),
  removed: z.boolean(),
}).strict();

export const removeAlertDataSchema = z.object({
  alertId: z.string().min(1),
  price: z.number().finite(),
  direction: z.enum(['above', 'below', 'cross']),
  removed: z.boolean(),
}).strict();

export const indicatorValuesDataSchema = z.object({
  format: z.enum(['concise', 'full']),
  indicatorId: z.string().min(1),
  values: z.record(z.unknown()),
}).strict();

const liveChartIdentitySchema = z.object({
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
}).strict();

export const addDrawingDataSchema = z.object({
  drawingId: z.string().min(1).nullable(),
  applied: z.literal(true),
  drawing: z.object({
    id: z.string().min(1).nullable(),
    type: z.string().min(1),
    pointCount: z.number().int().positive(),
    paneId: z.string().min(1).optional(),
    groupId: z.string().min(1).optional(),
  }).strict(),
  identity: liveChartIdentitySchema,
}).strict();

export const drawPatternDataSchema = z.object({
  chartId: z.string().min(1).nullable(),
  datasetId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  pattern: trimmedPatternSchema.nullable(),
  groupId: z.string().min(1).nullable(),
  drawingIds: z.array(z.string().min(1)),
  drawingCount: z.number().int().nonnegative(),
  replaced: z.boolean(),
  idempotencyKey: z.string().min(1).nullable(),
  failures: z.array(z.string().min(1)),
}).strict();

export const setZoomDataSchema = z.object({
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  direction: z.enum(['in', 'out']),
  factor: z.number().finite().min(1.05).max(5),
  zoomLevel: z.number().finite().nullable(),
}).strict();

export const resetViewDataSchema = z.object({
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  reset: z.literal(true),
  zoomLevel: z.number().finite().nullable(),
}).strict();

export const goToTimestampDataSchema = z.object({
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  targetTimestamp: z.number().finite(),
  actualTimestamp: z.number().finite().nullable(),
  mode: z.enum(['viewport', 'replay']),
}).strict();

export const annotateDataSchema = z.object({
  analysisId: z.string().min(1),
  datasetId: z.string().min(1),
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  provider: z.enum(['local', 'gateway']),
  verdict: z.enum(['long', 'short', 'stand_aside']),
  groupId: z.string().min(1),
  drawingIds: z.array(z.string()),
  drawingCount: z.number().int().nonnegative(),
  scope: z.enum(['context', 'trade']),
  idempotencyKey: z.string().min(1),
}).strict();

export const clearDrawingsDataSchema = z.object({
  planId: z.string().min(1),
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  groupIds: z.array(z.string().refine((value) => value.startsWith('romaco-mcp/'), {
    message: 'groupId must use reserved romaco-mcp/ namespace',
  })),
  removedCount: z.number().int().nonnegative(),
  scope: z.literal('romaco-agent-groups'),
}).strict();

export const clearAlertsDataSchema = z.object({
  planId: z.string().min(1),
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  alertIds: z.array(z.string().min(1)),
  removedCount: z.number().int().nonnegative(),
  scope: z.literal('current-chart-alerts'),
}).strict();

export const openPaperPositionDataSchema = z.object({
  chartId: z.string().min(1),
  symbol: z.string().min(1),
  timeframe: timeframeSchema,
  datasetId: z.string().min(1),
  position: z.object({
    mode: z.literal('paper'),
    side: z.enum(['long', 'short']),
    quantity: z.number().positive(),
    stopLoss: z.number().positive().optional(),
    takeProfit: z.number().positive().optional(),
    hostPositionId: z.string().min(1).max(256).optional(),
  }).strict(),
  idempotencyKey: z.string().min(1),
  replayed: z.boolean(),
}).strict();

export function describeDataset(dataset: {
  datasetId: string;
  symbol: string;
  timeframe: (typeof TIMEFRAMES)[number];
  source: 'yfinance' | 'raw';
  candles: ReadonlyArray<{ timestamp: number; close: number }>;
  fetchedAt: number;
}) {
  const first = dataset.candles[0];
  const last = dataset.candles[dataset.candles.length - 1];
  return {
    datasetId: dataset.datasetId,
    symbol: dataset.symbol,
    timeframe: dataset.timeframe,
    source: dataset.source,
    candleCount: dataset.candles.length,
    firstTimestamp: first?.timestamp ?? null,
    lastTimestamp: last?.timestamp ?? null,
    lastClose: last?.close ?? null,
    fetchedAt: dataset.fetchedAt,
  };
}
