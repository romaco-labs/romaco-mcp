import { VIEWPORT_STUDIES, type VisibleStudy } from '../../../../application/visibleStudy.js';
import type { ApplyVisibleStudyUseCase } from '../../../../application/use-cases/visibleChartStudy.js';
import type { TimestampUnit } from '../../../../domain/dataset/normalizeRawCandles.js';
import type { ApprovalPort } from '../../../../application/ports/approval.js';
import { ApplicationError } from '../../../../application/errors.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PATTERN_KINDS, type PatternHit } from '../../../../compression/types.js';
import type { DrawPatternUseCase } from '../../../../application/use-cases/drawPattern.js';
import { registerCatalogContractTool } from '../catalogContractTool.js';
import { PERSON_APPROVAL_NOTE } from '../personApproval.js';
import type { RegisterContractToolOptions, ToolWarning } from '../contracts.js';
import { drawPatternDataSchema } from '../outputSchemas.js';

const DESCRIPTION =
  'Draw the GEOMETRY of a detected chart pattern on the user\'s browser chart: head & shoulders ' +
  'neckline + silhouette, double top/bottom extremes + trigger line, triangle border trendlines, ' +
  'flag polyline — plus faint dotted target/invalidation levels when the pattern projects them. ' +
  'Patterns are re-detected from the loaded candles (deterministic math, never agent-supplied ' +
  'geometry) and only RECENT patterns qualify — if none match, nothing is drawn and that is the ' +
  'honest answer. Each pattern family owns one drawing group, so re-drawing a family replaces it ' +
  'atomically and the user\'s own drawings are never touched. Offer this after romaco_detect_patterns ' +
  'or romaco_thesis finds something; call it ONLY after the user accepts. Requires <McpBridge /> ' +
  'mounted and candles loaded (romaco_load_candles), with the SAME symbol/range on the chart.';

function describePattern(pattern: PatternHit) {
  return {
    kind: pattern.kind,
    confidence: pattern.confidence,
    anchor_count: pattern.points.length,
    ...(pattern.target_price !== undefined ? { target_price: pattern.target_price } : {}),
    ...(pattern.invalidation_price !== undefined
      ? { invalidation_price: pattern.invalidation_price }
      : {}),
  };
}

/** What the person approves: each drawing with its prices and dates. Long outlines show both ends and a count. */
function describeDrawings(drawings: VisibleStudy['drawings'], unit: TimestampUnit | null): string[] {
  const anchor = ({ timestamp, price }: { timestamp: number; price: number }) =>
    `${Number(price.toPrecision(8))} @ ${new Date(unit === 'seconds' ? timestamp * 1000 : timestamp).toISOString().slice(0, 16)}Z`;
  return drawings.map(({ drawingType, label, points }) => {
    const shown = points.length <= 8
      ? points.map(anchor)
      : [anchor(points[0]), `${points.length - 2} more`, anchor(points[points.length - 1])];
    return `${label ?? drawingType}: ${shown.join(', ')}`;
  });
}

export function registerDrawPattern(
  server: McpServer,
  useCase: DrawPatternUseCase,
  options: RegisterContractToolOptions = {},
  visible?: { apply: ApplyVisibleStudyUseCase; approvals: ApprovalPort },
): void {
  registerCatalogContractTool(
    server,
    'romaco_draw_pattern',
    {
      description: DESCRIPTION + ' Alternatively pass viewport from a romaco_get_visible_candles study preview. This mode rechecks the exact visible OHLCV and full identity. ' +
        'Viewport head_shoulders and cup_handle draw observed anchors. Report an asOf earlier than lastBarTimestamp as a historical formation. ' +
        'Omit its approvalToken for a confirmation challenge, then retry only after the user approves.' +
        PERSON_APPROVAL_NOTE,
      inputSchema: z.object({
        viewport: z.object({
          study: z.enum(VIEWPORT_STUDIES),
          proposalId: z.string().regex(/^[a-f0-9]{64}$/),
          approvalToken: z.string().min(32).optional(),
        }).strict().optional(),
        kind: z.enum(PATTERN_KINDS).optional().describe(
          'Pattern kind to draw. Omit to draw the highest-confidence recent pattern of any kind.',
        ),
        rank: z.number().int().min(0).optional().describe(
          '0-based confidence rank among matching recent patterns (0 = strongest). Default 0.',
        ),
      }),
      dataSchema: drawPatternDataSchema,
    },
    async (input) => {
      if (input.viewport) {
        if (input.kind !== undefined || input.rank !== undefined || !visible) {
          throw new ApplicationError('INVALID_ARGUMENT', 'Viewport study execution requires a configured viewport workflow and no session kind/rank.');
        }
        const { study, proposalId, approvalToken } = input.viewport;
        const scope = { action: 'romaco_draw_pattern.viewport', resourceId: proposalId };
        if (!approvalToken) {
          const { identity, proposal } = await visible.apply.validate(study, proposalId);
          const challenge = visible.approvals.issue(scope);
          throw new ApplicationError('APPROVAL_REQUIRED', 'Ask the user to approve the reviewed viewport proposal.', {
            recovery: { action: 'request_approval', instruction: 'After explicit approval retry with the returned viewport object.',
              parameters: { viewport: { study, proposalId, approvalToken: challenge.token }, identity: { ...identity },
                drawings: describeDrawings(proposal.drawings, proposal.timestampUnit), expiresAt: challenge.expiresAt } },
          });
        }
        if (visible.approvals.consume(scope, approvalToken) !== 'approved') {
          throw new ApplicationError('APPROVAL_INVALID', 'Request a new approval for this exact viewport proposal.');
        }
        const { identity, proposal, resourceIds, idempotencyKey } = await visible.apply.execute(study, proposalId);
        const warnings: ToolWarning[] = resourceIds.length === proposal.drawings.length ? [] : [{
          code: 'RESOURCE_IDS_INCOMPLETE', message: 'The host returned an incomplete drawing receipt.',
        }];
        return {
          data: { ...identity, viewportProposalId: proposalId, pattern: proposal.pattern ? describePattern(proposal.pattern) : null,
            ...(proposal.asOf !== undefined && proposal.lastBarTimestamp !== null && proposal.timestampUnit !== null ? {
              asOf: proposal.asOf, lastBarTimestamp: proposal.lastBarTimestamp, timestampUnit: proposal.timestampUnit,
            } : {}),
            groupId: proposal.groupId, drawingIds: resourceIds, drawingCount: proposal.drawings.length, replaced: true,
            idempotencyKey, failures: [] },
          context: { ...identity }, warnings, status: warnings.length ? 'partial' : 'ok',
          summary: `Applied ${proposal.drawings.length} approved ${study} drawing(s) to ${identity.chartId}.`,
        };
      }
      const result = await useCase.execute(input);
      const context = {
        datasetId: result.dataset.datasetId,
        symbol: result.dataset.symbol,
        timeframe: result.dataset.timeframe,
        ...(result.outcome === 'no-pattern'
          ? {}
          : { chartId: result.chartIdentity.chartId }),
      };

      if (result.outcome === 'no-pattern') {
        const requested = result.requestedKind ?? 'pattern';
        return {
          status: 'noop',
          data: {
            chartId: null,
            ...result.dataset,
            pattern: null,
            groupId: null,
            drawingIds: [],
            drawingCount: 0,
            replaced: false,
            idempotencyKey: null,
            failures: [],
          },
          summary: `No recent ${requested} detected (threshold gates not met) — nothing drawn.`,
          context,
        };
      }

      const pattern = describePattern(result.pattern);
      if (result.outcome === 'no-geometry') {
        return {
          status: 'noop',
          data: {
            chartId: result.chartIdentity.chartId,
            ...result.dataset,
            pattern,
            groupId: null,
            drawingIds: [],
            drawingCount: 0,
            replaced: false,
            idempotencyKey: null,
            failures: [],
          },
          summary: `${result.pattern.kind} detected but it carries no drawable anchor geometry — nothing drawn.`,
          context,
        };
      }

      const warnings: ToolWarning[] = [];
      if (result.resourceIds.length !== result.drawings.length) {
        warnings.push({
          code: 'RESOURCE_IDS_INCOMPLETE',
          message: `Host returned ${result.resourceIds.length} IDs for ${result.drawings.length} drawings.`,
        });
      }
      if (result.failures.includes('price-range-pin')) {
        warnings.push({
          code: 'VIEW_PIN_FAILED',
          message: 'Pattern drawings were replaced, but best-effort price-range pinning failed.',
        });
      }
      const extras = [
        result.pattern.target_price !== undefined
          ? `target ${result.pattern.target_price.toFixed(2)}`
          : null,
        result.pattern.invalidation_price !== undefined
          ? `invalidation ${result.pattern.invalidation_price.toFixed(2)}`
          : null,
      ].filter(Boolean).join(', ');
      return {
        status: warnings.length > 0 ? 'partial' : 'ok',
        data: {
          chartId: result.chartIdentity.chartId,
          ...result.dataset,
          pattern,
          groupId: result.groupId,
          drawingIds: [...result.resourceIds],
          drawingCount: result.drawings.length,
          replaced: true,
          idempotencyKey: result.idempotencyKey,
          failures: [...result.failures],
        },
        summary:
          `Drew ${result.pattern.kind} (confidence ${result.pattern.confidence.toFixed(2)}) — ` +
          `${result.drawings.length} drawing(s)${extras ? `, ${extras}` : ''}. ` +
          `Re-running replaces group '${result.groupId}'.`,
        context,
        warnings,
      };
    },
    options,
  );
}
