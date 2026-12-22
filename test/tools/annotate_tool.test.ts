import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestClient, v2ChartContext } from './_client.js';
import { bridge } from '../../src/bridge.js';
import { chartState } from '../../src/chartState.js';
import { session } from '../../src/session.js';
import { uptrendCandles, sidewaysCandles } from '../compression/fixtures.js';
import { analyzeSession } from '../../src/compression/analyze.js';
import type { LoadResponse } from '../../src/data/types.js';
import type { BridgeAction, BridgeAgentDrawingInput } from '../../src/types.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';
import { analyzeDataset, annotateReviewedFinding, reviewFinding } from '../../examples/agent-workflow/workflow.mjs';

const ANNOTATE_BINDING = {
  chartId: 'primary', symbol: 'TEST', resolution: '1d', datasetId: 'dataset-test',
  capabilities: { chartStateVersion: 2 as const },
};

// The chart's timestamp unit (ms here) is deliberately DIFFERENT from the MCP
// session candle unit (yfinance seconds). annotate must anchor on the chart's
// visible candle so the box lands in-range — this constant is what we assert.
const CHART_ANCHOR = 1_700_000_000_000;

function loadSession(candles: LoadResponse['candles']): void {
  session.setLastLoad({
    datasetId: createDatasetId('dataset-test'),
    source: 'raw', symbol: 'TEST', timeframe: '1d', candles, fetched_at: Date.now(),
  });
}

/** Every action annotate sent to the (mocked) bridge, in order. */
function allActions(): BridgeAction[] {
  return vi.mocked(bridge.executeAction).mock.calls.map((c) => c[0]);
}
function drawDrawings(): Array<BridgeAgentDrawingInput & { groupId: string }> {
  const replacement = allActions().find(
    (action): action is Extract<BridgeAction, { action: 'replaceAgentDrawingGroup' }> =>
      action.action === 'replaceAgentDrawingGroup',
  );
  return (replacement?.drawings ?? []).map((drawing) => ({
    ...drawing,
    groupId: replacement?.groupId ?? '',
  }));
}
async function approvedAnnotate(
  callTool: (name: string, args?: Record<string, unknown>) => Promise<any>,
  analysisId?: string,
) {
  const challenge = await callTool('romaco_annotate', analysisId ? { analysisId } : {});
  expect(challenge.raw.structuredContent).toMatchObject({
    status: 'error',
    error: { code: 'APPROVAL_REQUIRED' },
  });
  const parameters = challenge.raw.structuredContent.error.recovery.parameters;
  // What the person is asked to approve must say what will be drawn, not only an id.
  expect(parameters.verdict).toMatch(/^(long|short|stand_aside)$/);
  if (parameters.verdict !== 'stand_aside') {
    expect(parameters).toMatchObject({ entry: expect.any(Number), stop: expect.any(Number), target: expect.any(Number) });
  }
  return callTool('romaco_annotate', {
    analysisId: parameters.analysisId,
    approvalToken: parameters.approvalToken,
  });
}
const isPositionBox = (t: string): boolean => /Position$/.test(t); // longPosition | shortPosition

beforeEach(() => {
  vi.spyOn(bridge, 'chartId', 'get').mockReturnValue('primary');
  vi.spyOn(bridge, 'binding', 'get').mockReturnValue(ANNOTATE_BINDING);
  vi.spyOn(bridge, 'getContext').mockResolvedValue(v2ChartContext({
    symbol: 'TEST',
    resolution: '1d',
    visibleCandles: [
      { timestamp: CHART_ANCHOR - 86_400_000, open: 100, high: 110, low: 90, close: 105, volume: 1_000 },
      { timestamp: CHART_ANCHOR, open: 105, high: 115, low: 95, close: 110, volume: 1_100 },
    ],
  }, ANNOTATE_BINDING));
  vi.spyOn(bridge, 'executeAction').mockResolvedValue({ success: true });
});

afterEach(() => {
  chartState.clear();
  session.clear();
  vi.restoreAllMocks();
});

describe('romaco_annotate (stage 2)', () => {
  it('reviews two detached analyses and rejects chart changes after approval preview', async () => {
    const { client, close } = await createTestClient();
    try {
      const requests = [
        { symbol: 'TEST', timeframe: '1d', candles: uptrendCandles(220, 100, 0.6), datasetId: 'dataset-test' },
        { symbol: 'OTHER', timeframe: '1d', candles: uptrendCandles(220, 500, 0.6) },
      ];
      const [first, second] = await Promise.all(requests.map(input => analyzeDataset(client, input)));
      expect(first.datasetId).not.toBe(second.datasetId);
      expect(first.summary.meta.last_price).toBeLessThan(second.summary.meta.last_price);
      const review = await reviewFinding(client, first, async () => true);
      const declined = await annotateReviewedFinding(client, review, 'primary', async () => false);
      expect(declined.status).toBe('declined');
      expect(bridge.executeAction).not.toHaveBeenCalled();

      const originalContext = await vi.mocked(bridge.getContext)();
      const switched = { ...ANNOTATE_BINDING, chartId: 'other-cell' };
      await expect(annotateReviewedFinding(client, review, 'primary', async (scope: { datasetId: string }) => {
        expect(scope.datasetId).toBe(first.datasetId);
        vi.spyOn(bridge, 'chartId', 'get').mockReturnValue(switched.chartId);
        vi.spyOn(bridge, 'binding', 'get').mockReturnValue(switched);
        vi.mocked(bridge.getContext).mockResolvedValue(v2ChartContext({
          visibleCandles: (originalContext as { visibleCandles?: unknown }).visibleCandles,
        }, switched));
        return true;
      })).rejects.toThrow(/chart identity does not match/i);
      expect(bridge.executeAction).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('setup: dedups, then draws faint context + the bold position box under one group', async () => {
    const candles = uptrendCandles(220, 100, 0.6);
    loadSession(candles);
    const { thesis } = analyzeSession(candles);
    expect(thesis.setup, 'fixture should yield a setup').not.toBeNull();

    const { callTool, close } = await createTestClient();
    try {
      const res = await approvedAnnotate(callTool);
      expect(res.isError).toBe(false);

      // One atomic, idempotent group replacement owns the entire annotation.
      expect(allActions()[0]).toMatchObject({
        action: 'replaceAgentDrawingGroup',
        groupId: 'romaco-mcp/thesis',
      });

      const draws = drawDrawings();
      // Bold action box, exact entry/stop/target order.
      const box = draws.find((d) => isPositionBox(d.drawingType));
      expect(box).toBeTruthy();
      expect(box!.points.map((p) => p.price)).toEqual([
        thesis.setup!.entry,
        thesis.setup!.stop,
        thesis.setup!.target,
      ]);
      // Faint context levels (low opacity).
      const levels = draws.filter((d) => d.drawingType === 'horizontalLine');
      expect(levels.length).toBeGreaterThan(0);
      expect(levels.every((l) => (l.style?.opacity ?? 1) <= 0.4)).toBe(true);
      // Entry-zone band.
      expect(draws.some((d) => d.drawingType === 'rectangle')).toBe(true);
      // Everything under the one group, and journaled for replay.
      expect(draws.every((d) => d.groupId === 'romaco-mcp/thesis')).toBe(true);
      const journal = chartState.snapshot();
      expect(journal.drawings).toHaveLength(0);
      expect(journal.drawingGroups).toHaveLength(1);
      expect(journal.drawingGroups[0].action).toMatchObject({
        action: 'replaceAgentDrawingGroup',
        groupId: 'romaco-mcp/thesis',
        drawings: expect.arrayContaining(draws.map(({ groupId: _groupId, ...drawing }) => drawing)),
      });
    } finally {
      await close();
    }
  });

  it('anchors the box X on the chart visible candles (zone-left, ~20 bars back), not the MCP session unit (C1)', async () => {
    loadSession(uptrendCandles(220, 100, 0.6));
    const { callTool, close } = await createTestClient();
    try {
      await approvedAnnotate(callTool);
      const box = drawDrawings().find((d) => isPositionBox(d.drawingType))!;
      // Anchored ~20 bars back so the box overlaps visible candles instead of
      // hanging off the right edge. With a 2-candle mock, zone-left = vc[0].
      const ZONE_LEFT = CHART_ANCHOR - 86_400_000;
      expect(box.points.every((p) => p.timestamp === ZONE_LEFT)).toBe(true);
    } finally {
      await close();
    }
  });

  it('honest guard: stand_aside draws only context, never a setup', async () => {
    const candles = sidewaysCandles(220, 100, 1);
    loadSession(candles);
    const { thesis } = analyzeSession(candles);
    expect(thesis.verdict).toBe('stand_aside');

    const { callTool, close } = await createTestClient();
    try {
      const res = await approvedAnnotate(callTool);
      expect(res.isError).toBe(false);
      const draws = drawDrawings();
      expect(draws.some((d) => isPositionBox(d.drawingType))).toBe(false); // no entry/stop/target box
      expect(draws.some((d) => d.drawingType === 'rectangle')).toBe(false); // no entry zone
      expect(res.text).toMatch(/stand_aside/i);
    } finally {
      await close();
    }
  });

  it('errors clearly when no candles are loaded', async () => {
    session.clear();
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_annotate', {});
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/load_candles/i);
    } finally {
      await close();
    }
  });

  it.each([
    ['another chart of the same dataset', { chartId: 'other-cell' }, 'APPROVAL_INVALID'],
    ['a chart of another symbol', { symbol: 'TSLA', datasetId: 'dataset-tsla' }, 'CHART_CONTEXT_MISMATCH'],
  ])('writes nothing when %s is live after the approval, without expectedChartId', async (_name, change, code) => {
    loadSession(uptrendCandles(220, 100, 0.6));
    const { callTool, close } = await createTestClient();
    try {
      const challenge = await callTool('romaco_annotate');
      const { analysisId, approvalToken, expectedChartId } =
        (challenge.raw.structuredContent as any).error.recovery.parameters;
      expect(expectedChartId).toBe('primary');
      const other = { ...ANNOTATE_BINDING, ...change };
      vi.spyOn(bridge, 'chartId', 'get').mockReturnValue(other.chartId);
      vi.spyOn(bridge, 'binding', 'get').mockReturnValue(other);
      vi.mocked(bridge.getContext).mockResolvedValue(v2ChartContext({
        symbol: other.symbol, resolution: '1d',
        visibleCandles: [{ timestamp: CHART_ANCHOR, open: 105, high: 115, low: 95, close: 110, volume: 1_100 }],
      }, other));
      const res = await callTool('romaco_annotate', { analysisId, approvalToken });
      expect(res.raw.structuredContent).toMatchObject({ error: { code } });
      expect(drawDrawings()).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('errors with guidance when the chart bridge is not connected', async () => {
    loadSession(uptrendCandles(220, 100, 0.6));
    vi.mocked(bridge.getContext).mockRejectedValue(
      new Error('No chart connected. Open the Romaco chart in your browser and add <McpBridge /> to your app.'),
    );
    const { callTool, close } = await createTestClient();
    try {
      // Nobody is asked to approve a drawing that has no chart to go to.
      const res = await callTool('romaco_annotate');
      expect(res.isError).toBe(true);
      expect(res.raw.structuredContent).toMatchObject({ error: { code: 'CHART_NOT_CONNECTED' } });
      expect(res.text).toMatch(/McpBridge|No chart connected/i);
      expect(drawDrawings()).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('surfaces an error and journals nothing when the position box fails to draw', async () => {
    loadSession(uptrendCandles(220, 100, 0.6));
    vi.mocked(bridge.executeAction).mockResolvedValue({ success: false, error: 'Chart not ready' });
    const { callTool, close } = await createTestClient();
    try {
      const res = await approvedAnnotate(callTool);
      expect(res.isError).toBe(true);
      expect(chartState.snapshot().drawings).toHaveLength(0);
    } finally {
      await close();
    }
  });
});
