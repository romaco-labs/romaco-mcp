import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTestClient, v2ChartContext } from './_client.js';
import { bridge } from '../../src/bridge.js';
import { chartState } from '../../src/chartState.js';
import { session } from '../../src/session.js';
import { doubleTopCandles, headShouldersCandles } from '../compression/fixtures.js';
import type { LoadResponse } from '../../src/data/types.js';
import type { BridgeAction, BridgeAgentDrawingInput } from '../../src/types.js';
import type { ChartPort } from '../../src/application/ports/chart.js';
import { createChartId } from '../../src/domain/chart/model.js';
import { createDatasetId } from '../../src/domain/dataset/model.js';
import { registerDrawPattern } from '../../src/tools/draw_pattern.js';
import { DrawPatternUseCase } from '../../src/application/use-cases/drawPattern.js';
import { LegacySessionDatasetSource } from '../../src/bootstrap/LegacySessionDatasetSource.js';
import { LegacyChartJournal } from '../../src/bootstrap/LegacyChartJournal.js';

// Chart speaks milliseconds; the MCP session candles are unix seconds. The
// tool must sniff the mismatch and scale pattern timestamps ×1000.
const CHART_ANCHOR = 1_700_000_000_000;
const PATTERN_BINDING = {
  chartId: 'primary', symbol: 'TEST', resolution: '1h', datasetId: 'dataset-test',
  capabilities: { chartStateVersion: 2 as const },
};

function loadSession(candles: LoadResponse['candles'], symbol = 'TEST'): void {
  session.setLastLoad({
    datasetId: createDatasetId(`dataset-${symbol.toLowerCase()}`),
    source: 'raw', symbol, timeframe: '1h', candles, fetched_at: Date.now(),
  });
}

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

const chartCandle = (timestamp: number, low = 90, high = 131) => ({
  timestamp,
  open: 100,
  high,
  low,
  close: 105,
  volume: 1_000,
});

beforeEach(() => {
  vi.spyOn(bridge, 'chartId', 'get').mockReturnValue('primary');
  vi.spyOn(bridge, 'binding', 'get').mockReturnValue(PATTERN_BINDING);
  vi.spyOn(bridge, 'getContext').mockResolvedValue(v2ChartContext({
    symbol: 'TEST',
    resolution: '1h',
    visibleCandles: [chartCandle(CHART_ANCHOR - 86_400_000), chartCandle(CHART_ANCHOR)],
  }, PATTERN_BINDING));
  vi.spyOn(bridge, 'executeAction').mockResolvedValue({ success: true });
});

afterEach(() => {
  chartState.clear();
  session.clear();
  vi.restoreAllMocks();
});

describe('romaco_draw_pattern', () => {
  it('draws a recent head & shoulders: family group replace first, geometry + trigger lines, journaled', async () => {
    loadSession(headShouldersCandles());
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(false);
      expect(res.text).toMatch(/Drew head_shoulders/);
      expect(res.raw.structuredContent).toMatchObject({
        status: 'partial',
        data: {
          chartId: 'primary',
          datasetId: 'dataset-test',
          symbol: 'TEST',
          timeframe: '1h',
          pattern: { kind: 'head_shoulders' },
          groupId: 'romaco-mcp/pattern/hs',
          replaced: true,
        },
      });

      // Atomic family replace is the FIRST bridge action.
      expect(allActions()[0]).toMatchObject({
        action: 'replaceAgentDrawingGroup',
        groupId: 'romaco-mcp/pattern/hs',
      });

      const draws = drawDrawings();
      expect(draws.some((d) => d.drawingType === 'trendline')).toBe(true); // neckline
      expect(draws.some((d) => d.drawingType === 'brush')).toBe(true); // silhouette
      expect(draws.some((d) => d.label === 'head_shoulders target')).toBe(true);
      expect(draws.some((d) => d.label === 'head_shoulders invalidation')).toBe(true);
      expect(draws.every((d) => d.groupId === 'romaco-mcp/pattern/hs')).toBe(true);

      // Unit sniff: every drawn timestamp is the pattern's session-second ts ×1000.
      for (const d of draws) {
        for (const p of d.points) {
          expect(p.timestamp).toBeGreaterThan(1e12);
          expect(p.timestamp % 1000).toBe(0);
        }
      }

      // Journaled as one atomic desired-state command for reconnect replay.
      const journal = chartState.snapshot();
      expect(journal.drawings).toHaveLength(0);
      expect(journal.drawingGroups).toHaveLength(1);
      expect(journal.drawingGroups[0].action).toMatchObject({
        action: 'replaceAgentDrawingGroup',
        groupId: 'romaco-mcp/pattern/hs',
        drawings: expect.arrayContaining(draws.map(({ action: _action, groupId: _groupId, ...drawing }) => drawing)),
      });
    } finally {
      await close();
    }
  });

  it('re-running replaces the family group instead of stacking journal entries', async () => {
    loadSession(headShouldersCandles());
    const { callTool, close } = await createTestClient();
    try {
      await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      const afterFirst = chartState.snapshot().drawingGroups.length;
      await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(afterFirst).toBe(1);
      expect(chartState.snapshot().drawingGroups.length).toBe(1);
    } finally {
      await close();
    }
  });

  it('honest guard: a stale pattern (outside the recency window) draws nothing, not an error', async () => {
    // doubleTopCandles' second top sits just outside the final 25% of the series.
    loadSession(doubleTopCandles());
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'double_top' });
      expect(res.isError).toBe(false);
      expect(res.text).toMatch(/No recent double_top.*nothing drawn/);
      expect(res.raw.structuredContent).toMatchObject({
        status: 'noop',
        data: {
          chartId: null,
          datasetId: 'dataset-test',
          pattern: null,
          drawingCount: 0,
          replaced: false,
        },
      });
      expect(allActions()).toHaveLength(0); // not even a group remove
    } finally {
      await close();
    }
  });

  it('refuses to draw when the chart shows a different symbol', async () => {
    loadSession(headShouldersCandles(), 'AAPL');
    const binding = { ...PATTERN_BINDING, symbol: 'NVDA', datasetId: 'dataset-nvda' };
    vi.spyOn(bridge, 'binding', 'get').mockReturnValue(binding);
    vi.mocked(bridge.getContext).mockResolvedValue(v2ChartContext({
      symbol: 'NVDA',
      resolution: '1h',
      visibleCandles: [chartCandle(CHART_ANCHOR)],
    }, binding));
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/dataset-aapl|identity/i);
      expect(drawDrawings()).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('never pairs captured AAPL geometry with a later concurrent TSLA session', async () => {
    loadSession(headShouldersCandles(), 'AAPL');
    let releaseContext!: () => void;
    let contextRequested!: () => void;
    const requested = new Promise<void>((resolve) => { contextRequested = resolve; });
    const release = new Promise<void>((resolve) => { releaseContext = resolve; });
    const binding = { ...PATTERN_BINDING, symbol: 'TSLA', datasetId: 'dataset-tsla' };
    vi.spyOn(bridge, 'binding', 'get').mockReturnValue(binding);
    vi.mocked(bridge.getContext).mockImplementationOnce(async () => {
      contextRequested();
      await release;
      return v2ChartContext({
        symbol: 'TSLA',
        resolution: '1h',
        visibleCandles: [chartCandle(CHART_ANCHOR)],
      }, binding);
    });

    const { callTool, close } = await createTestClient();
    try {
      const drawing = callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      await requested;
      loadSession(headShouldersCandles(), 'TSLA');
      releaseContext();

      const result = await drawing;
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/dataset-aapl|identity/i);
      expect(allActions()).toHaveLength(0);
      expect(chartState.snapshot().drawingGroups).toHaveLength(0);
    } finally {
      releaseContext();
      await close();
    }
  });

  it('does not scale timestamps when the session already holds chart-unit (ms) candles', async () => {
    const msCandles = headShouldersCandles().map((c) => ({ ...c, timestamp: c.timestamp * 1000 }));
    loadSession(msCandles);
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(false);
      const draws = drawDrawings();
      expect(draws.length).toBeGreaterThan(0);
      const tsValues = msCandles.map((c) => c.timestamp);
      const min = Math.min(...tsValues);
      const max = Math.max(...tsValues);
      for (const d of draws.filter((x) => x.drawingType !== 'horizontalLine')) {
        for (const p of d.points) {
          expect(p.timestamp).toBeGreaterThanOrEqual(min);
          expect(p.timestamp).toBeLessThanOrEqual(max);
        }
      }
    } finally {
      await close();
    }
  });

  it('pins the Y range when the projected target falls outside the visible candles', async () => {
    loadSession(headShouldersCandles()); // target ≈ 70, below the fixture's lows
    vi.mocked(bridge.getContext).mockResolvedValue(v2ChartContext({
      symbol: 'TEST',
      resolution: '1h',
      visibleCandles: [
        chartCandle(CHART_ANCHOR - 86_400_000, 90, 131),
        chartCandle(CHART_ANCHOR, 92, 130),
      ],
    }, PATTERN_BINDING));
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(false);
      const pin = allActions().find(
        (a): a is Extract<BridgeAction, { action: 'setPriceRange' }> => a.action === 'setPriceRange',
      );
      expect(pin).toBeTruthy();
      expect(pin!.min).toBeLessThan(70); // target visible (with padding)
      expect(pin!.max).toBeGreaterThanOrEqual(131); // candles still visible
    } finally {
      await close();
    }
  });

  it('errors clearly when no candles are loaded', async () => {
    session.clear();
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', {});
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/load_candles/i);
    } finally {
      await close();
    }
  });

  it('errors with guidance when the chart bridge is not connected', async () => {
    loadSession(headShouldersCandles());
    vi.mocked(bridge.getContext).mockRejectedValue(
      new Error('No chart connected. Open the Romaco chart in your browser and add <McpBridge /> to your app.'),
    );
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(true);
      expect(res.text).toMatch(/McpBridge|No chart connected/i);
      expect(drawDrawings()).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('surfaces an enriched error and journals nothing when every draw fails', async () => {
    loadSession(headShouldersCandles());
    vi.mocked(bridge.executeAction).mockResolvedValue({ success: false, error: 'Chart not ready' });
    const { callTool, close } = await createTestClient();
    try {
      const res = await callTool('romaco_draw_pattern', { kind: 'head_shoulders' });
      expect(res.isError).toBe(true);
      expect(chartState.snapshot().drawings).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('fails closed when a ChartPort returns success:false instead of throwing', async () => {
    loadSession(headShouldersCandles());
    const identity = {
      chartId: createChartId('typed-port'), symbol: 'TEST', timeframe: '1h' as const,
      datasetId: createDatasetId('dataset-test'),
    };
    const chart: ChartPort = {
      isConnected: () => true,
      getIdentity: async () => identity,
      getContext: async () => ({
        identity,
        visibleCandles: [chartCandle(CHART_ANCHOR - 86_400_000), chartCandle(CHART_ANCHOR)],
      }),
      execute: async () => ({ success: true }),
      replaceDrawingGroup: async () => ({ success: false, error: 'host policy denied' }),
      captureSnapshot: async (format) => ({ format, dataUrl: '' }),
    };
    const server = new McpServer({ name: 'draw-pattern-port-test', version: '0.0.0' });
    registerDrawPattern(
      server,
      new DrawPatternUseCase(
        new LegacySessionDatasetSource(),
        chart,
        new LegacyChartJournal(),
      ),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: 'test', version: '0.0.0' }, { capabilities: {} });
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({
        name: 'romaco_draw_pattern',
        arguments: { kind: 'head_shoulders' },
      });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .filter((block) => block.type === 'text')
        .map((block) => block.text ?? '')
        .join('\n');
      expect(result.isError).toBe(true);
      expect(text).toContain('host policy denied');
      expect(chartState.snapshot().drawingGroups).toHaveLength(0);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
