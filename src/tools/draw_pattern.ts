import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { session } from '../session.js';
import { chartState } from '../chartState.js';
import { selectRecentPatterns } from '../compression/patterns.js';
import { cachedDetectPatterns } from '../compression/scanCache.js';
import { PATTERN_KINDS } from '../compression/types.js';
import { mapPatternToDrawings, patternGroupId } from './_patternDrawings.js';
import type { ChartPort } from '../application/ports/chart.js';
import {
  requireChartIdentityV2,
  type ChartIdentityV2,
} from '../domain/chart/model.js';

const DESC =
  'Draw the GEOMETRY of a detected chart pattern on the user\'s browser chart: head & shoulders ' +
  'neckline + silhouette, double top/bottom extremes + trigger line, triangle border trendlines, ' +
  'flag polyline — plus faint dotted target/invalidation levels when the pattern projects them. ' +
  'Patterns are re-detected from the loaded candles (deterministic math, never agent-supplied ' +
  'geometry) and only RECENT patterns qualify — if none match, nothing is drawn and that is the ' +
  'honest answer. Each pattern family owns one drawing group, so re-drawing a family replaces it ' +
  'atomically and the user\'s own drawings are never touched. Offer this after romaco_detect_patterns ' +
  'or romaco_thesis finds something; call it ONLY after the user accepts. Requires <McpBridge /> ' +
  'mounted and candles loaded (romaco_load_candles), with the SAME symbol/range on the chart.';

export function registerDrawPattern(server: McpServer, chart: ChartPort): void {
  server.registerTool(
    'romaco_draw_pattern',
    {
      description: DESC,
      inputSchema: {
        kind: z
          .enum(PATTERN_KINDS)
          .optional()
          .describe('Pattern kind to draw. Omit to draw the highest-confidence recent pattern of any kind.'),
        rank: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('0-based confidence rank among matching recent patterns (0 = strongest). Default 0.'),
      },
    },
    async ({ kind, rank }) => {
      // 1. Re-detect locally — same anti-drift principle as romaco_annotate.
      const load = session.getLastLoad();
      if (!load) {
        return {
          content: [{
            type: 'text' as const,
            text: 'No candle data loaded. Call romaco_load_candles first with source, symbol, and timeframe.',
          }],
          isError: true,
        };
      }
      if (!load.datasetId) {
        return {
          content: [{
            type: 'text' as const,
            text: 'Loaded candles lack datasetId. Reload through the V2 dataset workflow before drawing.',
          }],
          isError: true,
        };
      }
      // Capture candles and identity as one immutable workflow handle before any
      // await. A concurrent load must not let A geometry validate against B.
      const candles = load.candles;
      const all = cachedDetectPatterns(candles);
      const recent = selectRecentPatterns(all, candles[0].timestamp, candles[candles.length - 1].timestamp);
      const matching = (kind ? recent.filter((p) => p.kind === kind) : recent).sort(
        (a, b) => b.confidence - a.confidence,
      );
      const hit = matching[rank ?? 0];

      // Honest guard: absence of a pattern is a valid answer, not an error.
      if (!hit) {
        const what = kind ?? 'pattern';
        return {
          content: [{
            type: 'text' as const,
            text: `No recent ${what} detected (threshold gates not met) — nothing drawn.`,
          }],
        };
      }

      // 2. Chart context: fail fast without a bridge; sniff units; guard symbol.
      let tsScale = 1;
      let visLow = Infinity;
      let visHigh = -Infinity;
      let expectedIdentity: ChartIdentityV2 | null = null;
      try {
        const context = await chart.getContext({ includeCandles: true });
        expectedIdentity = requireChartIdentityV2(context.identity, 'Live chart identity');
        const vc = context.visibleCandles ?? [];
        for (const c of vc) {
          const lo = Number(c.low);
          const hi = Number(c.high);
          if (Number.isFinite(lo) && lo < visLow) visLow = lo;
          if (Number.isFinite(hi) && hi > visHigh) visHigh = hi;
        }
        const chartTs = vc[0]?.timestamp;
        if (!vc.length || !Number.isFinite(chartTs)) {
          return {
            content: [{ type: 'text' as const, text: 'romaco_draw_pattern: the chart has no visible candles to anchor on. Load a symbol in the chart first.' }],
            isError: true,
          };
        }
        // Session candles are unix seconds; the chart speaks milliseconds.
        // Sniff instead of hardcoding — raw-source sessions may already be ms.
        if (chartTs > 1e12 && candles[0].timestamp < 1e11) tsScale = 1000;

        if (
          context.identity.symbol !== load.symbol.toUpperCase()
          || context.identity.timeframe !== load.timeframe
          || context.identity.datasetId !== load.datasetId
        ) {
          return {
            content: [{
              type: 'text' as const,
              text: `romaco_draw_pattern: live chart identity does not match loaded dataset ${load.datasetId}.`,
            }],
            isError: true,
          };
        }
      } catch (err) {
        return {
          content: [{ type: 'text' as const, text: `romaco_draw_pattern: ${err instanceof Error ? err.message : String(err)}` }],
          isError: true,
        };
      }

      const groupId = patternGroupId(hit.kind);

      // 3. Build complete family payload, then replace it in one chart action.
      const drawings = mapPatternToDrawings(hit, tsScale, groupId);
      if (!drawings.length) {
        return {
          content: [{ type: 'text' as const, text: `${hit.kind} detected but it carries no drawable anchor geometry — nothing drawn.` }],
        };
      }
      const firstHitTs = Math.min(...hit.points.map((point) => point.ts));
      const lastHitTs = Math.max(...hit.points.map((point) => point.ts));
      const idempotencyKey = `${groupId}:${hit.kind}:${firstHitTs}:${lastHitTs}:${tsScale}`;
      try {
        const replaced = await chart.replaceDrawingGroup({
          groupId,
          drawings,
          expectedIdentity: expectedIdentity!,
          idempotencyKey,
        });
        if (!replaced.success) {
          throw new Error(replaced.error ?? 'Chart rejected atomic pattern replacement.');
        }
        const identity = expectedIdentity!;
        chartState.replaceDrawingGroup({
          action: 'replaceAgentDrawingGroup',
          groupId,
          idempotencyKey,
          expectedIdentity: {
            chartId: identity.chartId,
            symbol: identity.symbol!,
            resolution: identity.timeframe!,
            datasetId: identity.datasetId,
          },
          drawings: drawings.map(({ drawingType, points, label, style, paneId }) => ({
            drawingType, points, label, style, paneId,
          })),
        }, identity, replaced.resourceIds);
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `romaco_draw_pattern: ${error instanceof Error ? error.message : String(error)}` }],
          isError: true,
        };
      }

      // Keep the whole pattern visible: a projected target above the highs
      // (or below the lows) is clipped by the candle-only auto-fit. Pin the
      // Y range just wide enough — best-effort, mirrors romaco_annotate.
      if (Number.isFinite(visLow) && Number.isFinite(visHigh) && visHigh > visLow) {
        const levels = [hit.target_price, hit.invalidation_price].filter(
          (v): v is number => v !== undefined && Number.isFinite(v),
        );
        if (levels.length) {
          const needLow = Math.min(visLow, ...levels);
          const needHigh = Math.max(visHigh, ...levels);
          if (needLow < visLow || needHigh > visHigh) {
            const pad = (needHigh - needLow) * 0.04;
            try {
              await chart.execute(
                { action: 'setPriceRange', min: needLow - pad, max: needHigh + pad },
                { expectedIdentity: expectedIdentity! },
              );
            } catch {
              // best-effort view pin after successful atomic replacement
            }
          }
        }
      }

      const extras = [
        hit.target_price !== undefined ? `target ${hit.target_price.toFixed(2)}` : null,
        hit.invalidation_price !== undefined ? `invalidation ${hit.invalidation_price.toFixed(2)}` : null,
      ].filter(Boolean).join(', ');
      return {
        content: [{
          type: 'text' as const,
          text:
            `Drew ${hit.kind} (confidence ${hit.confidence.toFixed(2)}) — ${drawings.length} drawing(s)` +
            `${extras ? `, ${extras}` : ''}. Re-running replaces group '${groupId}'.`,
        }],
      };
    },
  );
}
