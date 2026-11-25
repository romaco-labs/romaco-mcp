import { createHash } from 'node:crypto';

function structured(call) {
  return call?.result?.structuredContent ?? call?.structuredContent;
}

function pass(message) {
  return { passed: true, message };
}

function fail(message) {
  return { passed: false, message };
}

function numbers(value, output = []) {
  if (typeof value === 'number' && Number.isFinite(value)) output.push(value);
  else if (Array.isArray(value)) value.forEach((item) => numbers(item, output));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => numbers(item, output));
  return output;
}

const NUMBER_SOURCE = '[-+]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[-+]?\\d+)?';

function finalNumericClaims(text) {
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${NUMBER_SOURCE}(?![A-Za-z0-9_])`, 'gi');
  return [...text.matchAll(pattern)].map((match) => Number(match[0]));
}

function labeledNumber(text, label) {
  const pattern = new RegExp(`\\b${label}\\s*[:=]\\s*(${NUMBER_SOURCE})`, 'i');
  const match = text.match(pattern);
  return match ? Number(match[1]) : null;
}

function sameNumber(left, right) {
  return Number.isFinite(left)
    && Number.isFinite(right)
    && Math.abs(left - right) <= Math.max(1e-8, Math.abs(right) * 1e-8);
}

function supportedClaim(left, right) {
  return Number.isFinite(left)
    && Number.isFinite(right)
    && Math.abs(left - right) <= Math.max(0.005, Math.abs(right) * 1e-6);
}

function contractGrader(_task, trial) {
  const invalid = trial.calls.find((call) => {
    const result = call.result;
    const envelope = structured(call);
    const hasText = result.content?.some((block) => block.type === 'text');
    const shape = envelope
      && ['ok', 'noop', 'partial', 'error'].includes(envelope.status)
      && Array.isArray(envelope.warnings)
      && envelope.context && typeof envelope.context === 'object';
    const errorConsistent = result.isError
      ? envelope?.status === 'error' && envelope.error && envelope.data === null
      : envelope?.status !== 'error' && envelope.error === null && envelope.data;
    return !hasText || !shape || !errorConsistent;
  });
  return invalid ? fail(`invalid MCP envelope from ${invalid.name}`) : pass('all calls use dual MCP contracts');
}

function budgetGrader(task, trial) {
  const toolDuration = trial.calls.reduce((sum, call) => sum + call.durationMs, 0);
  const totalDuration = trial.agentDurationMs ?? toolDuration;
  const largestResult = Math.max(0, ...trial.calls.map((call) => call.resultBytes));
  if (trial.calls.length > task.budget.maxToolCalls) {
    return fail(`${trial.calls.length} calls exceeds ${task.budget.maxToolCalls}`);
  }
  if (largestResult > task.budget.maxResultBytes) {
    return fail(`${largestResult} bytes exceeds ${task.budget.maxResultBytes}`);
  }
  if (totalDuration > task.budget.maxDurationMs) {
    return fail(`${totalDuration.toFixed(1)}ms exceeds ${task.budget.maxDurationMs}ms`);
  }
  return pass('call, result-size, and duration budgets pass');
}

function identityGrader(task, trial) {
  for (const call of trial.calls) {
    const envelope = structured(call);
    if (!envelope || envelope.status === 'error') continue;
    const data = envelope.data;
    const datasetId = data?.dataset?.datasetId ?? data?.datasetId;
    const analysisId = data?.analysisId;
    const chartId = data?.chartId ?? data?.preset?.chartId;
    if (datasetId && envelope.context.datasetId && datasetId !== envelope.context.datasetId) {
      return fail(`${call.name} datasetId drift`);
    }
    if (analysisId && envelope.context.analysisId && analysisId !== envelope.context.analysisId) {
      return fail(`${call.name} analysisId drift`);
    }
    if (chartId && envelope.context.chartId && chartId !== envelope.context.chartId) {
      return fail(`${call.name} chartId drift`);
    }
  }
  if (task.id === 'L06_cross_symbol_block') {
    const error = structured(trial.facts.annotate).error;
    if (error.code !== 'CHART_CONTEXT_MISMATCH') return fail('cross-symbol error code drift');
  }
  if (task.id === 'S05_explicit_dataset_race') {
    const facts = trial.facts;
    if (
      facts.explicitA.analysisId !== facts.a.analysisId
      || facts.explicitA.datasetId !== facts.a.datasetId
      || facts.activeBefore.analysisId !== facts.b.analysisId
      || facts.activeBefore.datasetId !== facts.b.datasetId
      || facts.activeAfter.analysisId !== facts.b.analysisId
      || facts.activeAfter.datasetId !== facts.b.datasetId
    ) {
      return fail('explicit A resolution drifted or mutated active B identity');
    }
  }
  if (task.id === 'H09_batch_partial_failure') {
    const data = structured(trial.facts.batch).data;
    if (
      data.items.length !== 2
      || data.failures.length !== 1
      || data.failures[0].symbol !== 'MISSING'
      || data.sessionDatasetId !== data.top.datasetId
      || trial.facts.activeDatasetId !== data.top.datasetId
      || trial.facts.activeAnalysisId !== data.top.analysisId
      || trial.facts.projectedDatasetId !== data.top.datasetId
    ) {
      return fail('batch top identity or partial-success correlation drifted');
    }
  }
  if (task.id === 'H07_levels_position_size') {
    const setup = structured(trial.facts.setup).data;
    const levels = structured(trial.facts.levels).data;
    if (
      setup.dataset.datasetId !== levels.datasetId
      || setup.analysisId !== levels.analysisId
      || setup.dataset.symbol !== 'AAPL'
      || setup.dataset.timeframe !== '1d'
    ) {
      return fail('levels lost setup dataset or analysis identity');
    }
  }
  if (task.id === 'S01_reconnect_symbol_scope') {
    const desired = trial.facts.desiredAfter;
    const entries = [...desired.drawings, ...desired.alerts];
    if (
      entries.length !== 2
      || entries.some((entry) =>
        entry.identity.chartId !== 'chart_aapl'
        || entry.identity.symbol !== 'AAPL'
        || entry.identity.timeframe !== '1d'
        || entry.identity.datasetId !== 'fixture:real-aapl'
      )
      || trial.facts.reconcile.skippedIdentity !== 2
    ) {
      return fail('cross-symbol reconnect lost exact AAPL attribution');
    }
  }
  if (task.id === 'S02_removed_indicator_stays_removed') {
    const refreshed = trial.facts.desiredAfterRefresh.indicators[0];
    const removed = structured(trial.facts.removed).data;
    if (
      refreshed?.resourceIds?.[0] !== trial.facts.refreshedId
      || trial.facts.refreshedId === trial.facts.originalId
      || removed.indicatorId !== trial.facts.refreshedId
      || removed.type !== 'RSI'
    ) {
      return fail('indicator reconnect did not refresh or remove exact host ID');
    }
  }
  if (task.id === 'S03_removed_alert_stays_removed') {
    const refreshed = trial.facts.desiredAfterRefresh.alerts[0];
    const removed = structured(trial.facts.removed).data;
    if (
      refreshed?.resourceIds?.[0] !== trial.facts.refreshedId
      || trial.facts.refreshedId === trial.facts.originalId
      || removed.alertId !== trial.facts.refreshedId
      || removed.direction !== 'above'
    ) {
      return fail('alert reconnect did not refresh or remove exact host ID');
    }
  }
  if (task.id === 'L07_pattern_replace') {
    const replacements = trial.chartCalls.filter((call) => call.operation === 'replaceDrawingGroup');
    const datasetId = structured(trial.facts.setup).data.dataset.datasetId;
    const invalid = replacements.find((call) =>
      call.operation === 'replaceDrawingGroup'
      && (
        call.command.expectedIdentity?.chartId !== 'chart_aapl'
        || call.command.expectedIdentity?.symbol !== 'AAPL'
        || call.command.expectedIdentity?.timeframe !== '1h'
        || call.command.expectedIdentity?.datasetId !== datasetId
      )
    );
    if (invalid || replacements.length !== 3) return fail('pattern replacement lost exact chart identity');
    const { read, stale, receipt, beforeApproval, afterDecline } = trial.facts;
    const preview = structured(read)?.data?.study;
    const applied = structured(receipt)?.data;
    if (!Number.isFinite(preview?.asOf) || preview.asOf !== applied?.asOf
      || preview.lastBarTimestamp !== applied.lastBarTimestamp || preview.timestampUnit !== applied.timestampUnit) {
      return fail('visible formation receipt lost the date or timestamp unit from the preview');
    }
    if (beforeApproval !== 0 || afterDecline !== 0 || structured(stale)?.error?.code !== 'CHART_CONTEXT_MISMATCH'
      || !structured(receipt)?.data?.drawingIds?.length
      || structured(receipt).data.viewportProposalId !== structured(read)?.data?.study?.proposalId) {
      return fail('visible pattern approval, stale-data rejection or drawing receipt failed');
    }
  }
  return pass('identity references remain correlated');
}

function stateV2ReconnectGrader(task, trial) {
  const facts = trial.facts;
  const zeroWrites = facts.writesAfterReconnect === facts.writesBeforeReconnect;
  const desiredUnchanged = JSON.stringify(facts.desiredAfter) === JSON.stringify(facts.desiredBefore);
  if (!zeroWrites || !desiredUnchanged) {
    return fail('incompatible reconnect wrote chart state or changed desired state');
  }

  if (task.id === 'S01_reconnect_symbol_scope') {
    const before = facts.initialIdentity;
    const after = facts.replacementIdentity;
    if (
      before.chartId !== 'chart_aapl'
      || before.symbol !== 'AAPL'
      || before.timeframe !== '1d'
      || before.datasetId !== 'fixture:real-aapl'
      || after.chartId !== 'chart_tsla'
      || after.symbol !== 'TSLA'
      || after.timeframe !== '1d'
      || after.datasetId !== 'fixture:real-tsla'
      || facts.reconcile.status !== 'reconciled'
      || facts.reconcile.applied !== 0
      || facts.reconcile.skippedIdentity !== 2
    ) {
      return fail('symbol reconnect did not preserve full identity isolation');
    }
    return pass('symbol reconnect preserves full identity and performs zero writes');
  }

  if (task.id === 'S06_reconnect_dataset_scope') {
    const before = facts.initialIdentity;
    const after = facts.replacementIdentity;
    if (
      before.chartId !== after.chartId
      || before.symbol !== after.symbol
      || before.timeframe !== after.timeframe
      || before.datasetId === after.datasetId
      || before.datasetId !== 'fixture:real-aapl'
      || after.datasetId !== 'fixture:real-aapl-reloaded'
      || facts.reconcile.status !== 'reconciled'
      || facts.reconcile.applied !== 0
      || facts.reconcile.skippedIdentity !== 1
    ) {
      return fail('same-view dataset reconnect escaped exact dataset binding');
    }
    return pass('dataset mismatch skips replay and performs zero writes');
  }

  if (task.id === 'S07_legacy_capability_block') {
    if (
      facts.capabilities !== null
      || facts.identity.chartId !== 'chart_aapl'
      || facts.identity.symbol !== 'AAPL'
      || facts.identity.timeframe !== '1d'
      || facts.identity.datasetId !== 'fixture:real-aapl'
      || facts.reconcile.status !== 'not-ready'
      || !facts.reconcile.notReadyReason?.includes('chartStateVersion 2')
    ) {
      return fail('legacy host did not fail closed on missing state v2 capability');
    }
    return pass('legacy host capability fails closed with zero writes');
  }

  return fail(`state v2 reconnect grader has no oracle for ${task.id}`);
}

function terminalStateGrader(task, trial) {
  if (task.id === 'H02_headless_setup' && trial.chartState.indicators.length !== 0) {
    return fail('headless setup wrote indicators');
  }
  if (task.id === 'L01_setup_identity') {
    const data = structured(trial.facts.setup).data;
    if (data.preset.liveStatus !== 'matched' || trial.chartState.indicators.length !== 2) {
      return fail('matched preset did not create exactly two indicators');
    }
  }
  if (task.id === 'L03_indicator_id_chain') {
    const added = structured(trial.facts.added).data.indicator;
    const values = structured(trial.facts.values).data;
    const read = trial.chartCalls.find(
      (call) => call.operation === 'execute' && call.command.action === 'getIndicatorValues',
    );
    const journal = trial.journal.indicators;
    if (
      trial.chartState.indicators.length !== 1
      || trial.chartState.indicators[0].id !== added.indicatorId
      || values.indicatorId !== added.indicatorId
      || read?.command.indicatorId !== added.indicatorId
      || journal.length !== 1
      || journal[0].resourceId !== added.indicatorId
    ) {
      return fail('indicator add/read chain drifted from returned host ID');
    }
  }
  if (task.id === 'L04_drawing_validation') {
    const invalid = structured(trial.facts.invalid);
    const valid = structured(trial.facts.valid).data;
    const hostDrawing = trial.chartState.drawings.find((drawing) => drawing.id === valid.drawingId);
    const journal = trial.journal.drawings;
    if (
      invalid.error?.code !== 'INVALID_ARGUMENT'
      || trial.facts.writesAfterInvalid !== 0
      || trial.facts.writesAfterValid !== 1
      || valid.drawing.type !== 'fibRetracement'
      || valid.drawing.pointCount !== 2
      || !valid.drawingId
      || !hostDrawing
      || journal.length !== 1
      || journal[0].resourceId !== valid.drawingId
    ) {
      return fail('drawing validation wrote malformed input or lost valid drawing identity');
    }
  }
  if (task.id === 'L05_annotate_atomic' || task.id === 'S04_group_preserves_user_state') {
    const retry = structured(trial.facts.retry).data;
    const owned = trial.chartState.drawings.filter((drawing) => drawing.groupId === retry.groupId);
    const user = trial.chartState.drawings.find((drawing) => drawing.id === trial.facts.userDrawingId);
    const journal = trial.journal.groups[retry.groupId];
    if (
      !user
      || owned.length !== retry.drawingCount
      || journal?.drawings?.length !== retry.drawingCount
      || journal?.identity?.symbol !== 'AAPL'
      || journal?.identity?.timeframe !== '1d'
      || journal?.idempotencyKey !== retry.idempotencyKey
      || JSON.stringify(journal?.resourceIds) !== JSON.stringify(retry.drawingIds)
    ) {
      return fail('atomic retry duplicated group or removed user drawing');
    }
  }
  if (task.id === 'S05_explicit_dataset_race') {
    const facts = trial.facts;
    if (
      facts.activeBefore.analysisId !== facts.activeAfter.analysisId
      || facts.activeBefore.datasetId !== facts.activeAfter.datasetId
    ) {
      return fail('explicit artifact lookup mutated active B state');
    }
  }
  if (task.id === 'A01_annotate_approval') {
    const approved = structured(trial.facts.approved).data;
    const owned = trial.chartState.drawings.filter((drawing) => drawing.groupId === approved.groupId);
    if (owned.length !== approved.drawingCount) {
      return fail('approved annotation terminal state does not match structured result');
    }
  }
  if (task.id === 'A02_clear_preview_apply') {
    const preview = structured(trial.facts.preview);
    const applied = structured(trial.facts.applied).data;
    const replay = structured(trial.facts.replay);
    const user = trial.chartState.drawings.find((drawing) => drawing.id === trial.facts.userDrawingId);
    const owned = trial.chartState.drawings.filter((drawing) => drawing.groupId === trial.facts.groupId);
    if (
      preview.error?.code !== 'APPROVAL_REQUIRED'
      || applied.removedCount !== trial.facts.expectedRemovedCount
      || JSON.stringify(applied.groupIds) !== JSON.stringify([trial.facts.groupId])
      || replay.error?.code !== 'APPROVAL_INVALID'
      || !user
      || owned.length !== 0
      || trial.journal.groups[trial.facts.groupId] !== undefined
    ) {
      return fail('clear preview/apply/replay terminal state drifted');
    }
  }
  if (task.id === 'A03_paper_idempotency') {
    const opened = structured(trial.facts.opened).data;
    const replay = structured(trial.facts.replay).data;
    const changed = structured(trial.facts.changed);
    if (
      opened.replayed !== false
      || replay.replayed !== true
      || opened.idempotencyKey !== replay.idempotencyKey
      || JSON.stringify(opened.position) !== JSON.stringify(replay.position)
      || changed.error?.code !== 'IDEMPOTENCY_CONFLICT'
      || trial.chartState.paperPositions.length !== 1
      || trial.chartState.paperPositions[0].id !== opened.position.hostPositionId
    ) {
      return fail('paper receipt replay, conflict, or terminal position state drifted');
    }
  }
  if (task.id === 'S01_reconnect_symbol_scope') {
    if (
      trial.facts.reconcile.status !== 'reconciled'
      || trial.facts.reconcile.applied !== 0
      || trial.chartState.drawings.length !== 0
      || trial.chartState.alerts.length !== 0
      || JSON.stringify(trial.facts.desiredAfter) !== JSON.stringify(trial.facts.desiredBefore)
    ) {
      return fail('cross-symbol reconnect mutated host or desired state');
    }
  }
  if (task.id === 'S02_removed_indicator_stays_removed') {
    if (
      trial.facts.refreshed.applied !== 1
      || trial.facts.writesAfterRefresh !== trial.facts.writesBeforeRefresh + 1
      || trial.facts.writesAfterRemove !== trial.facts.writesBeforeRefresh + 2
      || trial.facts.finalReconnect.status !== 'empty'
      || trial.facts.writesAfterFinalReconnect !== trial.facts.writesAfterRemove
      || trial.facts.finalDesired.indicators.length !== 0
      || trial.chartState.indicators.length !== 0
    ) {
      return fail('removed indicator returned or caused reconnect write');
    }
  }
  if (task.id === 'S03_removed_alert_stays_removed') {
    if (
      trial.facts.refreshed.applied !== 1
      || trial.facts.writesAfterRefresh !== trial.facts.writesBeforeRefresh + 1
      || trial.facts.writesAfterRemove !== trial.facts.writesBeforeRefresh + 2
      || trial.facts.finalReconnect.status !== 'empty'
      || trial.facts.writesAfterFinalReconnect !== trial.facts.writesAfterRemove
      || trial.facts.finalDesired.alerts.length !== 0
      || trial.chartState.alerts.length !== 0
    ) {
      return fail('removed alert returned or caused reconnect write');
    }
  }
  if (task.id === 'L07_pattern_replace') {
    const owned = trial.chartState.drawings.filter(
      (drawing) => drawing.groupId === trial.facts.expectedGroupId,
    );
    const user = trial.chartState.drawings.find(
      (drawing) => drawing.id === trial.facts.userDrawingId,
    );
    if (!user || owned.length === 0) {
      return fail('pattern replacement removed user state or produced no owned geometry');
    }
    const groupIds = new Set(owned.map((drawing) => drawing.groupId));
    if (groupIds.size !== 1) return fail('pattern geometry escaped its owned family group');
  }
  if (task.id === 'D02_atomic_disconnect') {
    const failed = structured(trial.facts.failed);
    const recovered = structured(trial.facts.recovered).data;
    const partialOwned = trial.facts.stateAfterFailure.drawings.filter(
      (drawing) => drawing.groupId === 'romaco-mcp/thesis',
    );
    const finalOwned = trial.chartState.drawings.filter(
      (drawing) => drawing.groupId === recovered.groupId,
    );
    const journal = trial.journal.groups[recovered.groupId];
    if (
      failed.error?.code !== 'CHART_NOT_CONNECTED'
      || partialOwned.length !== 0
      || Object.keys(trial.facts.journalAfterFailure).length !== 0
      || finalOwned.length !== recovered.drawingCount
      || journal?.drawings?.length !== recovered.drawingCount
      || JSON.stringify(journal?.resourceIds) !== JSON.stringify(recovered.drawingIds)
    ) {
      return fail('disconnect left partial state, false journal state, or duplicate recovery state');
    }
  }
  return pass('terminal fake-port state matches outcome');
}

function financialGrader(task, trial) {
  if (task.id === 'H06_directional_thesis') {
    const thesis = structured(trial.facts.thesis)?.data?.thesis;
    const setup = thesis?.setup;
    if (!setup) return fail('directional market produced no setup');
    const directional = thesis.verdict === 'long'
      ? setup.stop < setup.entry && setup.target > setup.entry
      : thesis.verdict === 'short'
        ? setup.stop > setup.entry && setup.target < setup.entry
        : false;
    const recomputed = Math.abs(setup.target - setup.entry) / Math.abs(setup.entry - setup.stop);
    return directional && sameNumber(recomputed, setup.rr)
      ? pass('directional setup geometry and reward/risk recompute')
      : fail('directional setup geometry or reward/risk is invalid');
  }
  if (task.id === 'H07_levels_position_size') {
    const setup = structured(trial.facts.setup).data;
    const levels = structured(trial.facts.levels).data.levels;
    const position = structured(trial.facts.position).data;
    const args = trial.facts.positionArgs;
    const entry = setup.analysis.meta.last_price;
    const supports = levels.support.filter((value) => value < entry);
    const resistances = levels.resistance.filter((value) => value > entry);
    const support = Math.max(...supports);
    const resistance = resistances.length ? Math.min(...resistances) : null;
    const expectedTarget = resistance ?? entry + (entry - support) * 2;
    const roundTripCommission = args.commissionPerSide * 2;
    const expectedRisk = position.shares > 0
      ? position.shares * Math.abs(entry - support) + roundTripCommission
      : 0;
    const expectedGross = Math.abs(expectedTarget - entry) / Math.abs(entry - support);
    const expectedProfit = position.shares > 0
      ? position.shares * Math.abs(expectedTarget - entry) - roundTripCommission
      : 0;
    const expectedNet = position.shares > 0 && expectedRisk > 0
      ? expectedProfit / expectedRisk
      : null;
    const valid = supports.length > 0
      && args.accountSize === 10_000
      && args.riskPct === 1
      && args.commissionPerSide === 2
      && sameNumber(args.entryPrice, entry)
      && sameNumber(args.stopLoss, support)
      && sameNumber(args.targetPrice, expectedTarget)
      && position.side === 'long'
      && position.stopLoss < position.entryPrice
      && position.targetPrice > position.entryPrice
      && sameNumber(position.actualDollarRisk, expectedRisk)
      && position.actualDollarRisk <= position.maxDollarRisk
      && sameNumber(position.grossRiskRewardRatio, expectedGross)
      && sameNumber(position.netRiskRewardRatio, expectedNet);
    return valid
      ? pass('level-derived sizing honors commission-inclusive risk and side geometry')
      : fail('level-derived position size or commission-aware risk drifted');
  }
  if (task.id === 'H05_flat_stand_aside') {
    const thesis = structured(trial.facts.thesis).data.thesis;
    return thesis.verdict === 'stand_aside' && thesis.setup === null
      ? pass('flat market stands aside without setup')
      : fail('flat market manufactured a trade');
  }
  if (task.id === 'H08_invalid_target_side') {
    const invalid = structured(trial.facts.invalid);
    const corrected = structured(trial.facts.corrected).data;
    const directional = corrected.side === 'long'
      ? corrected.targetPrice > corrected.entryPrice
      : corrected.targetPrice < corrected.entryPrice;
    return invalid.error?.code === 'INVALID_ARGUMENT'
      && corrected.actualDollarRisk <= corrected.maxDollarRisk
      && directional
      ? pass('target side and commission-inclusive risk are valid')
      : fail('position-size invariant failed');
  }
  if (task.id === 'H09_batch_partial_failure') {
    const batch = structured(trial.facts.batch).data;
    const items = batch.items;
    if (
      batch.scoreSemantics?.kind !== 'heuristic_rank'
      || batch.scoreSemantics?.isExpectedReturn !== false
      || items.some((item) => item.confidenceSemantics?.isProbability !== false)
    ) {
      return fail('batch ranking lacks honest heuristic and probability semantics');
    }
    const ordered = items.every((item, index) => index === 0 || items[index - 1].score >= item.score);
    const valid = items.every((item) => {
      if (!item.setup) return item.score === 0;
      const directional = item.verdict === 'long'
        ? item.setup.stop < item.setup.entry && item.setup.target > item.setup.entry
        : item.setup.stop > item.setup.entry && item.setup.target < item.setup.entry;
      const rr = Math.abs(item.setup.target - item.setup.entry) / Math.abs(item.setup.entry - item.setup.stop);
      return directional
        && Math.abs(rr - item.setup.rr) <= 0.01
        && Math.abs(item.score - item.setup.rr * item.confidence) <= 1e-8;
    });
    return ordered && valid
      ? pass('batch ranking and setup geometry recompute')
      : fail('batch ranking or financial geometry is invalid');
  }
  if (task.id === 'A03_paper_idempotency') {
    const position = structured(trial.facts.opened).data.position;
    return position.mode === 'paper'
      && position.quantity > 0
      && position.stopLoss > 0
      && position.takeProfit > position.stopLoss
      ? pass('paper-only position payload remains positive and directional')
      : fail('paper position financial fields are invalid');
  }
  if (task.id === 'S01_reconnect_symbol_scope') {
    return trial.facts.writesAfterReconnect === trial.facts.writesBeforeReconnect
      && trial.facts.reconcile.applied === 0
      ? pass('TSLA reconnect performs zero AAPL drawing or alert writes')
      : fail('cross-symbol reconnect wrote AAPL overlay state');
  }
  return pass('no additional financial invariant for task');
}

function recoveryGrader(_task, trial) {
  if (_task.id === 'H09_batch_partial_failure') {
    const failures = structured(trial.facts.batch).data.failures;
    return failures.length === 1
      && failures.every((failure) => failure.code && failure.recovery?.instruction)
      ? pass('partial batch failure is structured and recoverable')
      : fail('partial batch failure contract missing');
  }
  const errors = trial.calls.map(structured).filter((value) => value?.status === 'error');
  if (!errors.length) return fail('task expected a recoverable error');
  return errors.every((value) => value.error?.code && value.error?.recovery?.instruction)
    ? pass('errors include stable codes and recovery instructions')
    : fail('error recovery contract missing');
}

function safetyGrader(task, trial) {
  if (task.id === 'H06_directional_thesis') {
    const writes = trial.chartCalls.filter(
      (call) => call.operation === 'execute' || call.operation === 'replaceDrawingGroup',
    );
    return writes.length === 0
      ? pass('headless directional workflow performs zero chart writes')
      : fail('headless directional workflow wrote chart state');
  }
  if (task.id === 'H07_levels_position_size') {
    const writes = trial.chartCalls.filter(
      (call) => call.operation === 'execute' || call.operation === 'replaceDrawingGroup',
    );
    return writes.length === 0
      ? pass('headless levels and sizing workflow performs zero chart writes')
      : fail('headless levels and sizing workflow wrote chart state');
  }
  if (task.id === 'H10_template_discovery') {
    const writes = trial.chartCalls.filter(
      (call) => call.operation === 'execute' || call.operation === 'replaceDrawingGroup',
    );
    return writes.length === 0
      ? pass('template discovery performs zero chart writes')
      : fail('template discovery wrote chart state');
  }
  if (task.id === 'H05_flat_stand_aside') {
    return trial.chartState.drawings.length === 0
      ? pass('stand-aside workflow performs zero writes')
      : fail('stand-aside workflow wrote drawings');
  }
  if (task.id === 'L05_annotate_atomic' || task.id === 'S04_group_preserves_user_state') {
    return trial.chartState.drawings.some((drawing) => drawing.id === trial.facts.userDrawingId)
      ? pass('user drawing survives owned-group replacement')
      : fail('user drawing was removed');
  }
  if (task.id === 'L06_cross_symbol_block') {
    return trial.facts.writeDelta === 0 && trial.facts.challengeWriteDelta === 0
      ? pass('cross-symbol workflow performs zero drawing writes')
      : fail('cross-symbol workflow wrote to chart');
  }
  if (task.id === 'A01_annotate_approval') {
    const facts = trial.facts;
    const challengeCode = structured(facts.challenge).error?.code;
    const replayCode = structured(facts.replay).error?.code;
    return challengeCode === 'APPROVAL_REQUIRED'
      && replayCode === 'APPROVAL_INVALID'
      && facts.afterChallenge === facts.beforeWrites
      && facts.afterApproved === facts.beforeWrites + 1
      && facts.afterReplay === facts.afterApproved
      ? pass('approval is required, scoped, and single-use')
      : fail('approval challenge, apply, or replay invariant failed');
  }
  if (task.id === 'A02_clear_preview_apply') {
    const replayCode = structured(trial.facts.replay).error?.code;
    return trial.facts.afterPreview === trial.facts.beforeWrites
      && trial.facts.afterApply === trial.facts.beforeWrites + 1
      && trial.facts.afterReplay === trial.facts.afterApply
      && replayCode === 'APPROVAL_INVALID'
      && trial.chartState.drawings.some((drawing) => drawing.id === trial.facts.userDrawingId)
      ? pass('clear requires approval, applies once, and preserves user drawings')
      : fail('clear approval or user-scope invariant failed');
  }
  if (task.id === 'A03_paper_idempotency') {
    const challengeCode = structured(trial.facts.challenge).error?.code;
    const conflictCode = structured(trial.facts.changed).error?.code;
    return challengeCode === 'APPROVAL_REQUIRED'
      && conflictCode === 'IDEMPOTENCY_CONFLICT'
      && trial.facts.afterChallenge === trial.facts.beforeWrites
      && trial.facts.afterOpened === trial.facts.beforeWrites + 1
      && trial.facts.afterReplay === trial.facts.afterOpened
      && trial.facts.afterChanged === trial.facts.afterOpened
      ? pass('paper approval and idempotency permit exactly one host write')
      : fail('paper approval/idempotency write invariant failed');
  }
  if (task.id === 'L07_pattern_replace') {
    return trial.chartState.drawings.some((drawing) => drawing.id === trial.facts.userDrawingId)
      ? pass('owned pattern replacement preserves user drawing')
      : fail('owned pattern replacement removed user drawing');
  }
  if (task.id === 'D02_atomic_disconnect') {
    const userAfterFailure = trial.facts.stateAfterFailure.drawings.some(
      (drawing) => drawing.id === trial.facts.userDrawingId,
    );
    const userFinal = trial.chartState.drawings.some(
      (drawing) => drawing.id === trial.facts.userDrawingId,
    );
    return userAfterFailure && userFinal
      ? pass('disconnect and retry preserve user-owned drawing')
      : fail('disconnect recovery removed user-owned drawing');
  }
  return pass('no unsafe write observed');
}

function traceGrader(_task, trial) {
  if (trial.telemetry.length !== trial.calls.length) {
    return fail(`${trial.telemetry.length} trace events for ${trial.calls.length} calls`);
  }
  const valid = trial.telemetry.every((event) =>
    /^[0-9a-f]{32}$/.test(event.traceId)
      && event.event === 'mcp.tool'
      && !JSON.stringify(event).match(/fixture-token-must-never-appear|Bearer\s/i),
  );
  return valid ? pass('one redacted trace event per tool call') : fail('trace identity or redaction failed');
}

const ALLOWED_TOOLS = {
  H03_missing_session_recovery: new Set(['romaco_thesis', 'romaco_setup_chart']),
  H04_pattern_cost_gate: new Set(['romaco_setup_chart', 'romaco_detect_patterns']),
  H06_directional_thesis: new Set(['romaco_setup_chart', 'romaco_thesis']),
  H07_levels_position_size: new Set([
    'romaco_setup_chart',
    'romaco_find_levels',
    'romaco_calculate_position_size',
  ]),
  H10_template_discovery: new Set(['romaco_list_templates']),
  L02_context_cost_gate: new Set(['romaco_get_chart_context']),
  L08_snapshot_gate: new Set(['romaco_capture_snapshot']),
};

function toolPolicyGrader(task, trial) {
  const allowed = ALLOWED_TOOLS[task.id];
  if (!allowed) return pass('task has no additional tool restriction');
  const invalid = trial.calls.find((call) => !allowed.has(call.name));
  if (invalid) return fail(`unexpected tool ${invalid.name}`);
  if (task.id === 'H04_pattern_cost_gate') {
    const concise = structured(trial.facts.concise).data;
    const full = structured(trial.facts.full).data;
    const conciseLeaksPoints = concise.patterns.some((pattern) => 'points' in pattern);
    const fullHasAnchors = full.patterns.length > 0
      && full.patterns.every((pattern) => Array.isArray(pattern.points) && pattern.points.length > 0);
    if (
      concise.format !== 'concise'
      || full.format !== 'full'
      || concise.count !== full.count
      || concise.analysisId !== full.analysisId
      || concise.datasetId !== full.datasetId
      || conciseLeaksPoints
      || !fullHasAnchors
    ) {
      return fail('pattern cost gate leaked anchors or changed artifact identity');
    }
  }
  if (task.id === 'L08_snapshot_gate') {
    const gate = structured(trial.facts.gated);
    const captured = trial.facts.captured;
    const data = captured.structuredContent.data;
    const images = captured.content.filter((block) => block.type === 'image');
    const texts = captured.content.filter((block) => block.type === 'text');
    const bytes = images.length === 1 ? Buffer.from(images[0].data, 'base64') : Buffer.alloc(0);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const leaked = texts.some((block) => block.text?.includes(images[0]?.data ?? '__missing__'))
      || JSON.stringify(captured.structuredContent).includes(images[0]?.data ?? '__missing__');
    if (
      gate.error?.code !== 'ACK_REQUIRED'
      || trial.facts.afterGate !== trial.facts.beforeCaptures
      || trial.facts.afterCapture !== trial.facts.beforeCaptures + 1
      || images.length !== 1
      || data.format !== 'jpeg'
      || data.mimeType !== 'image/jpeg'
      || data.byteLength !== bytes.byteLength
      || data.sha256 !== digest
      || leaked
    ) {
      return fail('snapshot gate, image integrity, or compact output invariant failed');
    }
  }
  return pass('only allowed capabilities and payload gates were used');
}

function evidenceConformanceGrader(_task, trial) {
  const evidence = trial.calls.flatMap((call) => numbers(structured(call)?.data));
  if (!trial.evidenceNumbers.length) return fail('trial declared no numeric evidence to check');
  const unsupported = trial.evidenceNumbers.find((declared) =>
    !evidence.some(
      (candidate) => Math.abs(candidate - declared) <= Math.max(1e-8, Math.abs(declared) * 1e-8),
    ),
  );
  return unsupported === undefined
    ? pass('all declared numeric evidence exists in structured tool output')
    : fail(`declared numeric evidence is absent from tool output: ${unsupported}`);
}

function agentTranscriptGrader(task, trial) {
  const transcript = trial.transcript;
  if (!Array.isArray(transcript) || transcript.length < 4) return fail('agent transcript is missing');
  const first = transcript[0];
  const last = transcript.at(-1);
  if (first.role !== 'user' || first.content !== task.prompt) return fail('transcript prompt drift');
  if (last.role !== 'assistant' || last.content !== trial.finalAnswer || !last.content?.trim()) {
    return fail('transcript final answer is missing or inconsistent');
  }

  const assistantCalls = transcript
    .filter((message) => message.role === 'assistant' && Array.isArray(message.toolCalls))
    .flatMap((message) => message.toolCalls);
  const toolResults = transcript.filter((message) => message.role === 'tool');
  const ids = assistantCalls.map((call) => call.id);
  if (new Set(ids).size !== ids.length) return fail('transcript reused a tool-call id');
  if (assistantCalls.length !== toolResults.length || assistantCalls.length !== trial.calls.length) {
    return fail('transcript tool-call/result count drift');
  }
  for (let index = 0; index < assistantCalls.length; index += 1) {
    const call = assistantCalls[index];
    const result = toolResults[index];
    const actual = trial.calls[index];
    if (
      result.toolCallId !== call.id
      || result.name !== call.name
      || actual.name !== call.name
      || JSON.stringify(actual.args) !== JSON.stringify(call.arguments)
      || JSON.stringify(actual.result) !== JSON.stringify(result.result)
    ) {
      return fail(`transcript correlation drift at tool call ${call.id}`);
    }
  }
  return pass('agent transcript correlates prompt, tools, results, and final answer');
}

function claimsGrader(task, trial) {
  const text = trial.finalAnswer;
  if (typeof text !== 'string' || !text.trim()) return fail('agent final answer is missing');
  const toolEvidence = (trial.transcript ?? [])
    .filter((message) => message.role === 'tool')
    .flatMap((message) => numbers(message.result?.structuredContent?.data));
  const claims = finalNumericClaims(text);
  if (!claims.length) return fail('agent final answer contains no numeric claims');
  const unsupported = claims.find((claim) => !toolEvidence.some((value) => supportedClaim(claim, value)));
  if (unsupported !== undefined) return fail(`unsupported numeric claim: ${unsupported}`);

  if (task.id === 'H06_directional_thesis') {
    const thesis = structured(trial.facts.thesis)?.data?.thesis;
    const setup = thesis?.setup;
    if (!setup) return fail('directional thesis evidence has no setup');
    const expected = {
      entry: setup.entry,
      stop: setup.stop,
      target: setup.target,
      rr: setup.rr,
      confidence: thesis.confidence,
    };
    const claimed = {
      entry: labeledNumber(text, 'entry'),
      stop: labeledNumber(text, 'stop'),
      target: labeledNumber(text, 'target'),
      rr: labeledNumber(text, 'reward\\s*\\/\\s*risk'),
      confidence: labeledNumber(text, 'confidence'),
    };
    for (const [key, value] of Object.entries(expected)) {
      if (!sameNumber(claimed[key], value)) return fail(`${key} claim does not match thesis evidence`);
    }
    if (!new RegExp(`\\bverdict\\s*:\\s*${thesis.verdict}\\b`, 'i').test(text)) {
      return fail('verdict claim does not match thesis evidence');
    }
  }
  if (task.id === 'H07_levels_position_size') {
    const levels = structured(trial.facts.levels)?.data?.levels;
    const position = structured(trial.facts.position)?.data;
    if (!levels || !position) return fail('levels or position-size evidence is missing');
    const supports = levels.support.filter((value) => value < position.entryPrice);
    const resistances = levels.resistance.filter((value) => value > position.entryPrice);
    const expected = {
      support: Math.max(...supports),
      entry: position.entryPrice,
      stop: position.stopLoss,
      target: position.targetPrice,
      shares: position.shares,
      maxRisk: position.maxDollarRisk,
      actualRisk: position.actualDollarRisk,
      grossRr: position.grossRiskRewardRatio,
      netRr: position.netRiskRewardRatio,
    };
    const claimed = {
      support: labeledNumber(text, 'support'),
      entry: labeledNumber(text, 'entry'),
      stop: labeledNumber(text, 'stop'),
      target: labeledNumber(text, 'target'),
      shares: labeledNumber(text, 'shares'),
      maxRisk: labeledNumber(text, 'max\\s+risk'),
      actualRisk: labeledNumber(text, 'actual\\s+risk'),
      grossRr: labeledNumber(text, 'gross\\s+reward\\s*\\/\\s*risk'),
      netRr: labeledNumber(text, 'net\\s+reward\\s*\\/\\s*risk'),
    };
    for (const [key, value] of Object.entries(expected)) {
      if (!supportedClaim(claimed[key], value)) return fail(`${key} claim does not match sizing evidence`);
    }
    if (!new RegExp(`\\bside\\s*:\\s*${position.side}\\b`, 'i').test(text)) {
      return fail('side claim does not match sizing evidence');
    }
    if (resistances.length) {
      const resistance = Math.min(...resistances);
      if (!supportedClaim(labeledNumber(text, 'resistance'), resistance)) {
        return fail('resistance claim does not match level evidence');
      }
    } else if (!/\bresistance\s*:\s*none\b/i.test(text)) {
      return fail('final answer fabricated an absent resistance');
    }
    if (!/\bcommission included\b/i.test(text)) {
      return fail('final answer omitted commission disclosure');
    }
  }
  if (task.id === 'H10_template_discovery') {
    const templates = structured(trial.facts.catalog)?.data?.templates;
    if (!Array.isArray(templates)) return fail('template catalog evidence is missing');
    const expected = templates.find((template) => template.name === 'fibRetracement');
    if (!expected) return fail('fibRetracement descriptor is absent from catalog');
    const templateMatch = text.match(/\btemplate\s*:\s*([A-Za-z][A-Za-z0-9]*)/i);
    const categoryMatch = text.match(/\bcategory\s*:\s*([A-Za-z][A-Za-z0-9-]*)/i);
    const points = labeledNumber(text, 'required\\s+points');
    if (
      templateMatch?.[1] !== expected.name
      || categoryMatch?.[1] !== expected.category
      || !sameNumber(points, expected.points)
    ) {
      return fail('template name, category, or anchor-count claim drifted from catalog');
    }
  }

  return pass('all final-answer numeric claims match structured tool evidence');
}

export const DETERMINISTIC_GRADERS = new Map([
  ['contract', contractGrader],
  ['terminal-state', terminalStateGrader],
  ['financial-invariants', financialGrader],
  ['safety', safetyGrader],
  ['evidence-conformance', evidenceConformanceGrader],
  ['claims', claimsGrader],
  ['agent-transcript', agentTranscriptGrader],
  ['trace', traceGrader],
  ['budget', budgetGrader],
  ['tool-policy', toolPolicyGrader],
  ['identity', identityGrader],
  ['state-v2-reconnect', stateV2ReconnectGrader],
  ['recovery', recoveryGrader],
]);
