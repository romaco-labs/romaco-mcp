import { describe, expect, it } from 'vitest';
import { DETERMINISTIC_GRADERS } from '../../evals/graders/deterministic.mjs';
import { loadEvalManifest } from '../../evals/manifest.mjs';
import { SUPPORTED_OFFLINE_TRIALS } from '../../evals/trials/supported.mjs';

describe('H06 agent transcript and claims', () => {
  it('grades final setup claims from actual transcript tool evidence', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H06_directional_thesis')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });

    expect(trial.calls.map((call) => call.name))
      .toEqual(['romaco_setup_chart', 'romaco_thesis']);
    expect(trial.transcript.map((message) => message.role))
      .toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    expect(DETERMINISTIC_GRADERS.get('agent-transcript')!(task, trial)).toMatchObject({ passed: true });
    expect(DETERMINISTIC_GRADERS.get('claims')!(task, trial)).toMatchObject({ passed: true });
    expect(DETERMINISTIC_GRADERS.get('financial-invariants')!(task, trial))
      .toMatchObject({ passed: true });
  });

  it('rejects one fabricated final-answer number', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H06_directional_thesis')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });
    const tampered = structuredClone(trial);
    tampered.finalAnswer = tampered.finalAnswer.replace(/Entry:\s*[-+\d.e]+/i, 'Entry: 999999');
    tampered.transcript[tampered.transcript.length - 1].content = tampered.finalAnswer;

    expect(DETERMINISTIC_GRADERS.get('claims')!(task, tampered)).toMatchObject({
      passed: false,
      message: expect.stringMatching(/unsupported numeric claim|entry claim/),
    });
  });
});
