import {
  requireChartIdentityV2,
  type ChartIdentity,
  type ChartIdentityV2,
} from '../chart/model.js';

export type PaperPositionSide = 'long' | 'short';

export interface PaperPositionIntent {
  side: PaperPositionSide;
  quantity: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface PaperPositionReceipt extends PaperPositionIntent {
  mode: 'paper';
  chartIdentity: ChartIdentityV2;
  idempotencyKey: string;
  hostPositionId?: string;
}

export function assertPaperPositionIntent(intent: PaperPositionIntent): void {
  if (!Number.isFinite(intent.quantity) || intent.quantity <= 0) {
    throw new Error('Paper position quantity must be finite and greater than zero.');
  }
  for (const [name, value] of [['stopLoss', intent.stopLoss], ['takeProfit', intent.takeProfit]] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
      throw new Error(`Paper position ${name} must be finite and greater than zero.`);
    }
  }
}

function part(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  return `${text.length}:${text}`;
}

/** Collision-resistant canonical identity without runtime or crypto dependencies. */
export function paperPositionFingerprint(
  identity: ChartIdentity,
  intent: PaperPositionIntent,
): string {
  const exactIdentity = requireChartIdentityV2(identity, 'Paper position identity');
  assertPaperPositionIntent(intent);
  return [
    'paper-position-v1',
    part(exactIdentity.chartId),
    part(exactIdentity.symbol),
    part(exactIdentity.timeframe),
    part(exactIdentity.datasetId),
    part(intent.side),
    part(intent.quantity),
    part(intent.stopLoss),
    part(intent.takeProfit),
  ].join('|');
}
