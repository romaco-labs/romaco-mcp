import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAnnotate } from '../../../src/adapters/inbound/mcp/tools/annotateThesis.js';
import { registerGetChartContext } from '../../../src/adapters/inbound/mcp/tools/getChartContext.js';
import { registerListPanes } from '../../../src/adapters/inbound/mcp/tools/listPanes.js';
import { registerCaptureSnapshot } from '../../../src/adapters/inbound/mcp/tools/captureSnapshot.js';
import { cupHandleCandles, headShouldersCandles, vBottomCandles } from '../../compression/fixtures.js';
import { getVisibleCandlesDataSchema } from '../../../src/adapters/inbound/mcp/outputSchemas.js';
import { registerGetVisibleCandles } from '../../../src/adapters/inbound/mcp/tools/getVisibleCandles.js';
import { registerAddIndicator } from '../../../src/adapters/inbound/mcp/tools/addIndicator.js';
import { registerGetIndicatorValues } from '../../../src/adapters/inbound/mcp/tools/getIndicatorValues.js';
import {
  registerGoToTimestamp,
  registerSetZoom,
} from '../../../src/adapters/inbound/mcp/tools/chartView.js';
import type { AnnotateThesisUseCase } from '../../../src/application/use-cases/annotateThesis.js';
import type { ChartPort } from '../../../src/application/ports/chart.js';
import { createAnalysisId } from '../../../src/domain/analysis/model.js';
import { createChartId } from '../../../src/domain/chart/model.js';
import { createDatasetId } from '../../../src/domain/dataset/model.js';
import { InMemoryApprovalStore } from '../../../src/adapters/outbound/security/InMemoryApprovalStore.js';
import { ChartViewUseCase } from '../../../src/application/use-cases/chartView.js';
import { GetVisibleCandlesUseCase } from '../../../src/application/use-cases/getVisibleCandles.js';

const identity = {
  chartId: createChartId('chart_aapl'),
  symbol: 'AAPL',
  timeframe: '1d' as const,
  datasetId: createDatasetId('dataset_aapl'),
};

function chart(): ChartPort {
  return {
    isConnected: () => true,
    getIdentity: async () => identity,
    getContext: async () => ({
      identity,
      visibleCandles: [
        { timestamp: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 1_000 },
        { timestamp: 1_700_003_600, open: 101, high: 104, low: 100, close: 103, volume: 1_200 },
      ],
      raw: {
        symbol: 'AAPL',
        resolution: '1d',
        currentPrice: 150,
        totalCandles: 400,
        existingIndicators: [],
        existingDrawings: [],
        panels: [],
      },
    }),
    execute: async (command) => {
      if (command.action === 'listPanes') {
        return { success: true, data: { panes: [{ id: 'main', alias: 'main', indicators: [] }] } };
      }
      if (command.action === 'addIndicator') {
        return { success: true, data: { indicatorId: 'rsi-14' }, resourceIds: ['rsi-14'] };
      }
      if (command.action === 'getIndicatorValues') {
        return {
          success: true,
          data: { id: 'rsi-14', name: 'RSI', params: [14], series: [{ key: 'value', values: [45, 55] }] },
        };
      }
      if (command.action === 'zoomIn') return { success: true, data: { zoomLevel: 2.5 } };
      if (command.action === 'resetView') return { success: true, data: { zoomLevel: 1 } };
      if (command.action === 'goToTimestamp') {
        return {
          success: true,
          data: { mode: 'replay', barIndex: 7, actualTimestamp: command.timestamp + 1_000 },
        };
      }
      return { success: true };
    },
    replaceDrawingGroup: async () => ({ success: true }),
    captureSnapshot: async (format) => ({
      format,
      dataUrl: format === 'jpeg'
        ? 'data:image/jpeg;base64,/9j/2Q=='
        : 'data:image/png;base64,iVBORw0KGgo=',
    }),
  };
}

describe('live hex MCP output contracts', () => {
  let server: McpServer;
  let client: Client;
  let chartPort: ChartPort;

  beforeEach(async () => {
    server = new McpServer({ name: 'live-contract-test', version: '0.0.0' });
    chartPort = chart();
    const artifact = {
      analysisId: createAnalysisId('analysis_aapl'),
      datasetId: identity.datasetId,
      provider: 'local' as const,
      summary: {},
      thesis: {
        bias: 'bullish' as const,
        verdict: 'long' as const,
        confidence: 0.8,
        bull: [],
        bear: [],
        setup: { entry: 150, stop: 145, target: 160, rr: 2, basis: 'fixture' },
        invalidation: { price: 145, reason: 'stop' },
        horizon: 'position' as const,
        notes: [],
      },
      schemaVersion: 'thesis-v1' as const,
      createdAt: 1,
    };
    registerGetChartContext(server, chartPort);
    registerListPanes(server, chartPort);
    registerCaptureSnapshot(server, chartPort);
    registerGetVisibleCandles(server, new GetVisibleCandlesUseCase(chartPort));
    registerAddIndicator(server, chartPort, {
      recordIndicator: () => {},
      replaceDrawingGroup: () => {},
    });
    registerGetIndicatorValues(server, chartPort);
    registerSetZoom(server, new ChartViewUseCase(chartPort));
    registerGoToTimestamp(server, new ChartViewUseCase(chartPort));
    registerAnnotate(server, {
      resolveTarget: async () => identity,
      execute: async () => ({
        artifact,
        dataset: {
          datasetId: identity.datasetId,
          source: 'raw',
          symbol: 'AAPL',
          timeframe: '1d',
          candles: [],
          fetchedAt: 1,
        },
        chartIdentity: identity,
        groupId: 'romaco-mcp/thesis',
        drawings: [{ action: 'addDrawing', drawingType: 'horizontalLine', points: [] }, {
          action: 'addDrawing', drawingType: 'longPosition', points: [],
        }],
        resourceIds: ['drawing_1', 'drawing_2'],
        idempotencyKey: 'idem_1',
      }),
    } as unknown as AnnotateThesisUseCase, {
      resolve: async () => artifact,
    }, new InMemoryApprovalStore({ createToken: () => 'approval_'.padEnd(43, 'x') }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'live-client', version: '0.0.0' }, { capabilities: {} });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
  });

  it('returns canonical chart identity with concise chart context', async () => {
    const result = await client.callTool({ name: 'romaco_get_chart_context', arguments: {} });
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        format: 'concise',
        chartId: 'chart_aapl',
        identity: {
          chartId: 'chart_aapl',
          symbol: 'AAPL',
          timeframe: '1d',
          datasetId: 'dataset_aapl',
        },
        context: { lastPrice: 150, totalCandles: 400 },
      },
      context: {
        chartId: 'chart_aapl',
        datasetId: 'dataset_aapl',
      },
    });
  });

  it('returns chartId with validated pane records', async () => {
    const result = await client.callTool({ name: 'romaco_list_panes', arguments: {} });
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      data: { chartId: 'chart_aapl', panes: [{ id: 'main', alias: 'main' }] },
    });
  });

  it('returns concise visible-candle summary and explicitly gated raw candles', async () => {
    const concise = await client.callTool({
      name: 'romaco_get_visible_candles',
      arguments: {},
    });
    expect(concise.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        format: 'concise',
        chartId: 'chart_aapl',
        identity: { datasetId: 'dataset_aapl' },
        candles: { count: 2, first_ts: 1_700_000_000, last_ts: 1_700_003_600 },
      },
    });

    const full = await client.callTool({
      name: 'romaco_get_visible_candles',
      arguments: { acknowledgeHighTokenCost: true },
    });
    expect(full.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        format: 'full',
        chartId: 'chart_aapl',
        candles: [
          { timestamp: 1_700_000_000, close: 101 },
          { timestamp: 1_700_003_600, close: 103 },
        ],
      },
    });
  });

  it.each([
    { kind: 'cup_handle', makeBars: cupHandleCandles, scale: 1, retrospective: false },
    { kind: 'cup_handle', makeBars: cupHandleCandles, scale: 1000, retrospective: true },
    { kind: 'head_shoulders', makeBars: headShouldersCandles, scale: 1, retrospective: true },
  ])('returns dated $kind evidence on the wire (scale=$scale, retrospective=$retrospective)', async ({ kind, makeBars, scale, retrospective }) => {
    const candles = makeBars().map(c => ({ ...c, timestamp: c.timestamp * scale }));
    const lastQualifying = candles.at(-1)!;
    if (retrospective) {
      // A later drop breaks the cup handle and exceeds the H&S measured target.
      candles.push({ timestamp: lastQualifying.timestamp + 3600 * scale, open: 41, high: 42, low: 39, close: 40, volume: 1000 });
    }
    const context = await chartPort.getContext();
    chartPort.getContext = async () => ({ ...context, visibleCandles: candles });
    const result = await client.callTool({ name: 'romaco_get_visible_candles', arguments: { study: kind } });
    expect(result.structuredContent).toMatchObject({ status: 'ok', data: { study: {
      asOf: lastQualifying.timestamp, lastBarTimestamp: candles.at(-1)!.timestamp,
      timestampUnit: scale === 1 ? 'seconds' : 'milliseconds', pattern: { kind },
    } } });
    const { study } = getVisibleCandlesDataSchema.parse(result.structuredContent!.data);
    const pattern = study!.pattern!;
    expect(pattern).not.toHaveProperty('target_price');
    expect(pattern).not.toHaveProperty('invalidation_price');
    expect(pattern.points.map(point => point.role)).not.toContain('arc');
    expect(study!.drawings.length).toBeGreaterThan(0);
    const anchors = [
      ...pattern.points.map(point => ({ timestamp: point.ts, price: point.price })),
      ...study!.drawings.flatMap(drawing => drawing.points),
    ];
    for (const anchor of anchors) {
      expect(anchor.timestamp).toBeLessThanOrEqual(lastQualifying.timestamp);
      const candle = candles.find(c => c.timestamp === anchor.timestamp)!;
      expect([candle.high, candle.low, candle.close]).toContain(anchor.price);
    }
  });

  it('returns no formation date, geometry or proposal for an unqualified viewport', async () => {
    const context = await chartPort.getContext();
    chartPort.getContext = async () => ({ ...context, visibleCandles: vBottomCandles() });
    const result = await client.callTool({ name: 'romaco_get_visible_candles', arguments: { study: 'cup_handle' } });
    expect(result.structuredContent).toMatchObject({ status: 'ok', data: { study: {
      pattern: null, drawings: [], proposalId: null,
    } } });
    const { study } = getVisibleCandlesDataSchema.parse(result.structuredContent!.data);
    expect(study).not.toHaveProperty('asOf');
  });

  it('gates snapshots and returns image once with compact integrity metadata', async () => {
    const gated = await client.callTool({
      name: 'romaco_capture_snapshot',
      arguments: { format: 'jpeg' },
    });
    expect(gated.structuredContent).toMatchObject({
      status: 'error',
      error: { code: 'ACK_REQUIRED' },
    });

    const result = await client.callTool({
      name: 'romaco_capture_snapshot',
      arguments: { format: 'jpeg', acknowledgeHighTokenCost: true },
    });
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        format: 'jpeg',
        mimeType: 'image/jpeg',
        byteLength: 4,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
      context: { chartId: 'chart_aapl' },
    });
    const images = result.content.filter((block) => block.type === 'image');
    expect(images).toHaveLength(1);
    expect(JSON.stringify(result.structuredContent)).not.toContain('/9j/2Q==');
  });

  it('chains indicator reads through exact host indicatorId', async () => {
    const added = await client.callTool({
      name: 'romaco_add_indicator',
      arguments: { indicatorType: 'RSI', params: [14] },
    });
    expect(added.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        indicator: { indicatorId: 'rsi-14', type: 'RSI', params: [14] },
        applied: true,
      },
    });
    const values = await client.callTool({
      name: 'romaco_get_indicator_values',
      arguments: { indicatorId: 'rsi-14' },
    });
    expect(values.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        format: 'concise',
        indicatorId: 'rsi-14',
        values: { id: 'rsi-14', name: 'RSI', lastValues: { value: 55 } },
      },
    });
  });

  it('returns exact identity and resulting zoom for zoom and reset', async () => {
    const zoom = await client.callTool({
      name: 'romaco_set_zoom',
      arguments: { direction: 'in', factor: 2 },
    });
    expect(zoom.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: 'Zoomed in' }),
    ]));
    expect(zoom.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        chartId: 'chart_aapl',
        datasetId: 'dataset_aapl',
        direction: 'in',
        factor: 2,
        zoomLevel: 2.5,
      },
    });

    const reset = await client.callTool({ name: 'romaco_reset_view', arguments: {} });
    expect(reset.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: 'View reset to auto-fit' }),
    ]));
    expect(reset.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        chartId: 'chart_aapl',
        datasetId: 'dataset_aapl',
        reset: true,
        zoomLevel: 1,
      },
    });
  });

  it('returns requested and actual replay timestamps with exact identity', async () => {
    const result = await client.callTool({
      name: 'romaco_go_to_timestamp',
      arguments: { timestamp: 1_700_000_000_000 },
    });
    expect(result.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: expect.stringContaining('Chart moved to timestamp') }),
    ]));
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        chartId: 'chart_aapl',
        datasetId: 'dataset_aapl',
        targetTimestamp: 1_700_000_000_000,
        actualTimestamp: 1_700_000_001_000,
        mode: 'replay',
      },
    });
  });

  it('returns analysis/chart/resource identities for an atomic annotation', async () => {
    const challenge = await client.callTool({
      name: 'romaco_annotate',
      arguments: { analysisId: 'analysis_aapl' },
    });
    expect(challenge.structuredContent).toMatchObject({
      status: 'error',
      error: { code: 'APPROVAL_REQUIRED' },
    });
    const approvalToken = (challenge.structuredContent as any).error.recovery.parameters.approvalToken;
    const result = await client.callTool({
      name: 'romaco_annotate',
      arguments: { analysisId: 'analysis_aapl', approvalToken },
    });
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      data: {
        analysisId: 'analysis_aapl',
        datasetId: 'dataset_aapl',
        chartId: 'chart_aapl',
        provider: 'local',
        verdict: 'long',
        groupId: 'romaco-mcp/thesis',
        drawingIds: ['drawing_1', 'drawing_2'],
        drawingCount: 2,
        scope: 'trade',
        idempotencyKey: 'idem_1',
      },
    });
    const replay = await client.callTool({
      name: 'romaco_annotate',
      arguments: { analysisId: 'analysis_aapl', approvalToken },
    });
    expect(replay.structuredContent).toMatchObject({
      status: 'error',
      error: { code: 'APPROVAL_INVALID' },
    });
  });

  it('advertises strict output schemas for all migrated live tools', async () => {
    const tools = await client.listTools();
    for (const name of [
      'romaco_get_chart_context',
      'romaco_get_visible_candles',
      'romaco_list_panes',
      'romaco_capture_snapshot',
      'romaco_add_indicator',
      'romaco_get_indicator_values',
      'romaco_annotate',
    ]) {
      expect(tools.tools.find((tool) => tool.name === name)?.outputSchema).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    }
  });
});
