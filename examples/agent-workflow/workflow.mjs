async function dataFrom(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const contract = result.structuredContent;
  if (result.isError || !contract?.data) {
    throw new Error(contract?.error?.message ?? `${name} did not return structured data`);
  }
  return contract.data;
}

/** Analyst role: each job gets its own dataset without changing the active session. */
export async function analyzeDataset(client, { symbol, timeframe, candles, datasetId }) {
  const { dataset } = await dataFrom(client, 'romaco_load_candles', {
    source: 'raw', symbol, timeframe, rawCandles: candles, activate: false,
    ...(datasetId === undefined ? {} : { datasetId }),
  });
  const finding = await dataFrom(client, 'romaco_analyze_market', { datasetId: dataset.datasetId });
  if (finding.datasetId !== dataset.datasetId ||
      finding.dataset.provenance?.datasetHash !== dataset.provenance?.datasetHash) {
    throw new Error('Analysis does not match the loaded dataset');
  }
  return finding;
}

/** Reviewer role: resolve the exact artifact and make a decision without chart access. */
export async function reviewFinding(client, finding, decide) {
  const artifact = await dataFrom(client, 'romaco_thesis', { analysisId: finding.analysisId });
  if (artifact.analysisId !== finding.analysisId || artifact.datasetId !== finding.datasetId ||
      artifact.dataProvenance?.datasetHash !== finding.dataset.provenance?.datasetHash) {
    throw new Error('Review does not match the analysis artifact');
  }
  const approved = await decide({ artifact, summary: finding.summary, dataset: finding.dataset });
  return { approved: approved === true, analysisId: finding.analysisId, datasetId: finding.datasetId };
}

/** Publisher role: the application supplies the human confirmation callback. */
export async function annotateReviewedFinding(client, review, chartId, confirm) {
  if (!review.approved) return { status: 'declined' };
  const args = { analysisId: review.analysisId, expectedChartId: chartId };
  const preview = await client.callTool({ name: 'romaco_annotate', arguments: args });
  const error = preview.structuredContent?.error;
  const challenge = error?.recovery?.parameters;
  if (error?.code !== 'APPROVAL_REQUIRED' || challenge?.expectedChartId !== chartId ||
      challenge?.analysisId !== review.analysisId || challenge?.datasetId !== review.datasetId ||
      typeof challenge?.approvalToken !== 'string') {
    throw new Error(error?.message ?? 'Expected a scoped chart approval');
  }
  // Pass the scope to the user, while the coordinator retains the one-time token.
  if (await confirm({ ...args, datasetId: review.datasetId, expiresAt: challenge.expiresAt }) !== true) {
    return { status: 'declined' };
  }
  const receipt = await dataFrom(client, 'romaco_annotate', { ...args, approvalToken: challenge.approvalToken });
  return { status: 'applied', receipt };
}
