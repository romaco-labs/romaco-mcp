import type { Candle } from '../../compression/types.js';
import type { DatasetId, Timeframe } from '../dataset/model.js';

declare const chartIdBrand: unique symbol;

/** Shared ceiling for one chart bridge artifact or wire payload. */
export const MAX_CHART_TRANSFER_BYTES = 8 * 1024 * 1024;

export type ChartId = string & { readonly [chartIdBrand]: 'ChartId' };

export function createChartId(value: string): ChartId {
  const normalized = value.trim();
  if (!normalized) throw new Error('ChartId cannot be empty.');
  return normalized as ChartId;
}

export interface ChartIdentity {
  chartId: ChartId;
  symbol?: string;
  timeframe?: Timeframe;
  datasetId?: DatasetId;
}

/** Exact chart/data binding required by every chart mutation. */
export interface ChartIdentityV2 extends ChartIdentity {
  symbol: string;
  timeframe: Timeframe;
  datasetId: DatasetId;
}

export interface ChartCapabilities {
  chartStateVersion: 2;
}

export function isChartIdentityV2(identity: ChartIdentity): identity is ChartIdentityV2 {
  return typeof identity.symbol === 'string'
    && identity.symbol.length > 0
    && identity.timeframe !== undefined
    && typeof identity.datasetId === 'string'
    && identity.datasetId.length > 0;
}

export function requireChartIdentityV2(
  identity: ChartIdentity,
  label = 'Chart identity',
): ChartIdentityV2 {
  if (!isChartIdentityV2(identity)) {
    throw new Error(`${label} requires chartId, symbol, timeframe, and datasetId.`);
  }
  return identity;
}

export function sameChartIdentityV2(expected: ChartIdentityV2, actual: ChartIdentityV2): boolean {
  return expected.chartId === actual.chartId
    && expected.symbol === actual.symbol
    && expected.timeframe === actual.timeframe
    && expected.datasetId === actual.datasetId;
}

export interface ChartDrawingStyle {
  color?: string;
  lineWidth?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  opacity?: number;
  fillColor?: string;
}

export interface ChartDrawingPoint {
  timestamp: number;
  price: number;
}

export type ChartCommand =
  | { action: 'addIndicator'; indicatorType: string; params?: number[] }
  | {
      action: 'addDrawing';
      drawingType: string;
      points: ChartDrawingPoint[];
      label?: string;
      style?: ChartDrawingStyle;
      paneId?: string;
      groupId?: string;
    }
  | { action: 'zoomIn'; factor?: number }
  | { action: 'zoomOut'; factor?: number }
  | { action: 'resetView' }
  | { action: 'addAlert'; price: number; options?: { direction?: 'above' | 'below' | 'cross'; note?: string } }
  | { action: 'clearDrawings' }
  | { action: 'removeDrawingsByGroup'; groupId: string }
  | { action: 'openPaperLong'; quantity: number; stopLoss?: number; takeProfit?: number }
  | { action: 'openPaperShort'; quantity: number; stopLoss?: number; takeProfit?: number }
  | { action: 'getIndicatorValues'; indicatorId?: string; indicatorName?: string }
  | { action: 'goToTimestamp'; timestamp: number }
  | { action: 'listPanes' }
  | { action: 'removeAlert'; alertId: string }
  | { action: 'clearAlerts' }
  | { action: 'removeIndicator'; indicatorId: string }
  | { action: 'setPriceRange'; min: number; max: number };

export interface ChartCommandResult {
  success: boolean;
  error?: string;
  data?: unknown;
  resourceIds?: readonly string[];
}

export interface ChartContext {
  identity: ChartIdentity;
  capabilities?: ChartCapabilities;
  visibleCandles?: readonly Candle[];
  totalCandles?: number;
  indicators?: readonly ChartIndicatorState[];
  drawings?: readonly ChartDrawingState[];
  alerts?: readonly ChartAlertState[];
  raw?: unknown;
}

export interface ChartIndicatorState {
  id?: string;
  type: string;
  params: readonly number[];
}

export interface ChartDrawingState {
  id?: string;
  type: string;
  points: readonly ChartDrawingPoint[];
}

export interface ChartAlertState {
  id?: string;
  price: number;
  direction: 'above' | 'below' | 'cross';
}

export interface ReplaceDrawingGroupCommand {
  groupId: string;
  drawings: readonly Extract<ChartCommand, { action: 'addDrawing' }>[];
  expectedIdentity: ChartIdentity;
  idempotencyKey: string;
}

export interface ChartSnapshot {
  format: 'png' | 'jpeg';
  dataUrl: string;
}

export function normalizeOptionalChartSymbol(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toUpperCase();
  return normalized || undefined;
}

const TIMEFRAMES: ReadonlySet<string> = new Set([
  '1m', '2m', '5m', '15m', '30m',
  '1h', '2h', '4h',
  '1d', '5d', '1w', '1mo', '3mo',
]);

export function parseChartTimeframe(value: unknown): Timeframe | undefined {
  return typeof value === 'string' && TIMEFRAMES.has(value)
    ? value as Timeframe
    : undefined;
}

/** Shown when a connected chart reports a symbol but no timeframe. */
export const MISSING_TIMEFRAME_HINT =
  'The chart did not report its timeframe; romaco-charts 1.0.2 and older do not. ' +
  'Upgrade romaco-charts to 1.0.3 or later.';

/** Appends the upgrade hint when only the timeframe is missing. */
export function withIdentityHint(
  message: string,
  identity: { symbol?: string | null; timeframe?: string | null },
): string {
  return identity.symbol && !identity.timeframe ? `${message} ${MISSING_TIMEFRAME_HINT}` : message;
}
