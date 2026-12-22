import { timestampUnit } from '../../domain/dataset/normalizeRawCandles.js';
import { isChartIdentityV2 } from '../../domain/chart/model.js';
import { mapDrawingWriteError } from './drawPattern.js';
import { ApplicationError } from '../errors.js';
import type { ChartPort } from '../ports/chart.js';
import type { ChartJournalPort } from '../ports/chartJournal.js';
import { computeVisibleStudy, type ViewportStudy } from '../visibleStudy.js';
import type { GetVisibleCandlesResult, GetVisibleCandlesUseCase } from './getVisibleCandles.js';

export async function prepareVisibleStudy(input: GetVisibleCandlesResult, study: ViewportStudy) {
  const { identity, candles } = input;
  const unit = candles.length ? timestampUnit(candles[0].timestamp) : null;
  if (candles.some((c, i) => !Number.isSafeInteger(c.timestamp) || c.timestamp <= 0 || timestampUnit(c.timestamp) !== unit || (i > 0 && c.timestamp <= candles[i - 1].timestamp))) {
    throw new ApplicationError('CHART_NOT_READY', 'Visible studies require unique, increasing bar timestamps.');
  }
  const analysis = computeVisibleStudy(study, candles);
  const key = JSON.stringify(['visible-study/v1', identity.chartId, identity.symbol, identity.timeframe, identity.datasetId,
    study, candles.map(c => [c.timestamp, c.open, c.high, c.low, c.close, c.volume]), analysis.drawings]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const proposalId = analysis.drawings.length && isChartIdentityV2(identity)
    ? Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    : null;
  return {
    ...analysis, proposalId, source: 'chart-viewport' as const, barCount: candles.length,
    timestampUnit: unit, observedAt: new Date().toISOString(),
    firstBarTimestamp: candles[0]?.timestamp ?? null, lastBarTimestamp: candles.at(-1)?.timestamp ?? null,
  };
}

export class ApplyVisibleStudyUseCase {
  constructor(
    private readonly source: GetVisibleCandlesUseCase,
    private readonly chart: ChartPort,
    private readonly journal: ChartJournalPort,
  ) {}

  async validate(study: ViewportStudy, proposalId: string) {
    const visible = await this.source.execute();
    const proposal = await prepareVisibleStudy(visible, study);
    if (!isChartIdentityV2(visible.identity) || proposal.proposalId !== proposalId) {
      throw new ApplicationError('CHART_CONTEXT_MISMATCH', 'Visible bars, identity or geometry changed. Request a fresh visible study.', {
        recovery: { action: 'retry', instruction: 'Preview the current viewport again and review the fresh proposal.' },
      });
    }
    return { identity: visible.identity, proposal };
  }

  async execute(study: ViewportStudy, proposalId: string) {
    const { identity, proposal } = await this.validate(study, proposalId);
    const { groupId, drawings } = proposal;
    const idempotencyKey = `visible:${proposalId}`;
    let result;
    try {
      result = await this.chart.replaceDrawingGroup({ groupId, drawings, expectedIdentity: identity, idempotencyKey });
    } catch (error) {
      throw mapDrawingWriteError(error);
    }
    if (!result.success) throw new ApplicationError('ACTION_DENIED', result.error ?? 'The chart host declined the drawings.');
    const resourceIds = [...(result.resourceIds ?? [])];
    this.journal.replaceDrawingGroup(groupId, drawings, identity, idempotencyKey, resourceIds);
    return { identity, proposal, resourceIds, idempotencyKey };
  }
}
