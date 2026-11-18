import {
  createChartId,
  normalizeOptionalChartSymbol,
  parseChartTimeframe,
  type ChartAlertState,
  type ChartCapabilities,
  type ChartContext,
  type ChartDrawingState,
  type ChartIdentity,
  type ChartIndicatorState,
} from '../../../domain/chart/model.js';
import { createDatasetId } from '../../../domain/dataset/model.js';

interface RawChartContext {
  identity?: unknown;
  capabilities?: unknown;
  symbol?: unknown;
  resolution?: unknown;
  datasetId?: unknown;
  visibleCandles?: unknown;
  totalCandles?: unknown;
  existingIndicators?: unknown;
  existingDrawings?: unknown;
  alerts?: unknown;
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseVisibleCandles(value: unknown): ChartContext['visibleCandles'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('Chart visibleCandles must be an array.');
  return value.map((candidate, index) => {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
      throw new Error(`Invalid chart candle at index ${index}.`);
    }
    const candle = candidate as Record<string, unknown>;
    const volume = candle.volume === undefined ? 0 : candle.volume;
    if (
      !finite(candle.timestamp)
      || !finite(candle.open)
      || !finite(candle.high)
      || !finite(candle.low)
      || !finite(candle.close)
      || !finite(volume)
      || volume < 0
      || candle.high < Math.max(candle.open, candle.low, candle.close)
      || candle.low > Math.min(candle.open, candle.high, candle.close)
    ) {
      throw new Error(`Invalid chart candle at index ${index}: expected finite ordered OHLCV.`);
    }
    return {
      timestamp: candle.timestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume,
    };
  });
}

function optionalId(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value) throw new Error(`Invalid chart ${field}.`);
  return value;
}

function array(value: unknown, field: string): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Chart ${field} must be an array.`);
  return value;
}

function record(value: unknown, field: string, index: number): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid chart ${field} at index ${index}.`);
  }
  return value as Record<string, unknown>;
}

function parseIndicators(value: unknown): ChartIndicatorState[] {
  return array(value, 'existingIndicators').flatMap((candidate, index) => {
    try {
      const indicator = record(candidate, 'indicator', index);
      if (typeof indicator.name !== 'string' || !indicator.name) return [];
      const params = indicator.params === undefined ? [] : indicator.params;
      if (!Array.isArray(params) || !params.every(finite)) return [];
      return [{
        ...(optionalId(indicator.id, 'indicator id') ? { id: indicator.id as string } : {}),
        type: indicator.name,
        params,
      }];
    } catch {
      return [];
    }
  });
}

function parseDrawingPoints(value: unknown, index: number) {
  return array(value, `drawing points at index ${index}`).map((candidate, pointIndex) => {
    const point = record(candidate, 'drawing point', pointIndex);
    if (!finite(point.timestamp) || !finite(point.price)) {
      throw new Error(`Invalid chart drawing point at index ${index}.${pointIndex}.`);
    }
    return { timestamp: point.timestamp, price: point.price };
  });
}

function parseDrawings(value: unknown): ChartDrawingState[] {
  return array(value, 'existingDrawings').flatMap((candidate, index) => {
    try {
      const drawing = record(candidate, 'drawing', index);
      if (typeof drawing.type !== 'string' || !drawing.type) return [];
      return [{
        ...(optionalId(drawing.id, 'drawing id') ? { id: drawing.id as string } : {}),
        type: drawing.type,
        points: parseDrawingPoints(drawing.points, index),
      }];
    } catch {
      return [];
    }
  });
}

function parseAlerts(value: unknown): ChartAlertState[] {
  return array(value, 'alerts').flatMap((candidate, index) => {
    try {
      const alert = record(candidate, 'alert', index);
      if (!finite(alert.price)) return [];
      const direction = alert.direction ?? 'cross';
      if (!['above', 'below', 'cross'].includes(direction as string)) return [];
      return [{
        ...(optionalId(alert.id, 'alert id') ? { id: alert.id as string } : {}),
        price: alert.price,
        direction: direction as ChartAlertState['direction'],
      }];
    } catch {
      return [];
    }
  });
}

export function mapChartIdentity(chartId: string, raw: unknown): ChartIdentity {
  const context = (raw ?? {}) as RawChartContext;
  const nested = optionalRecord(context.identity);
  if (nested?.chartId !== undefined && nested.chartId !== chartId) {
    throw new Error(`Chart context identity mismatch: expected ${chartId}, got ${String(nested.chartId)}.`);
  }
  const rawDatasetId = nested?.datasetId ?? context.datasetId;
  const datasetId = typeof rawDatasetId === 'string' && rawDatasetId.trim()
    ? createDatasetId(rawDatasetId)
    : undefined;
  return {
    chartId: createChartId(chartId),
    symbol: normalizeOptionalChartSymbol(nested?.symbol ?? context.symbol),
    timeframe: parseChartTimeframe(nested?.resolution ?? context.resolution),
    datasetId,
  };
}

export function mapChartCapabilities(raw: unknown): ChartCapabilities | undefined {
  const context = (raw ?? {}) as RawChartContext;
  const capabilities = optionalRecord(context.capabilities);
  return capabilities?.chartStateVersion === 2 ? { chartStateVersion: 2 } : undefined;
}

export function mapChartContext(chartId: string, raw: unknown): ChartContext {
  const context = (raw ?? {}) as RawChartContext;
  if (context.totalCandles !== undefined && (!Number.isInteger(context.totalCandles) || (context.totalCandles as number) < 0)) {
    throw new Error('Invalid chart totalCandles.');
  }
  return {
    identity: mapChartIdentity(chartId, raw),
    capabilities: mapChartCapabilities(raw),
    visibleCandles: parseVisibleCandles(context.visibleCandles),
    ...(context.totalCandles === undefined ? {} : { totalCandles: context.totalCandles as number }),
    indicators: parseIndicators(context.existingIndicators),
    drawings: parseDrawings(context.existingDrawings),
    alerts: parseAlerts(context.alerts),
    raw,
  };
}
