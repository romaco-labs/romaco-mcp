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

describe('H07 level-derived position sizing', () => {
  it('grades correlated levels, commission-aware sizing, and final claims', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H07_levels_position_size')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });

    expect(trial.calls.map((call) => call.name)).toEqual([
      'romaco_setup_chart',
      'romaco_find_levels',
      'romaco_calculate_position_size',
    ]);
    expect(trial.transcript.map((message) => message.role))
      .toEqual(['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
    for (const grader of task.graderRefs) {
      expect(DETERMINISTIC_GRADERS.get(grader)!(task, trial), grader)
        .toMatchObject({ passed: true });
    }
  });

  it('rejects a fabricated commission-aware risk claim', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H07_levels_position_size')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });
    const tampered = structuredClone(trial);
    tampered.finalAnswer = tampered.finalAnswer.replace(
      /Actual risk:\s*[-+\d.e]+/i,
      'Actual risk: 999999',
    );
    tampered.transcript[tampered.transcript.length - 1].content = tampered.finalAnswer;

    expect(DETERMINISTIC_GRADERS.get('claims')!(task, tampered)).toMatchObject({
      passed: false,
      message: expect.stringMatching(/unsupported numeric claim|actualRisk claim/),
    });
  });
});

describe('H10 template discovery', () => {
  it('grades catalog-backed template and anchor-count claims without chart writes', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H10_template_discovery')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });

    expect(trial.calls.map((call) => call.name)).toEqual(['romaco_list_templates']);
    expect(trial.transcript.map((message) => message.role))
      .toEqual(['user', 'assistant', 'tool', 'assistant']);
    for (const grader of task.graderRefs) {
      expect(DETERMINISTIC_GRADERS.get(grader)!(task, trial), grader)
        .toMatchObject({ passed: true });
    }
  });

  it('rejects a fabricated Fibonacci anchor count', async () => {
    const manifest = loadEvalManifest();
    const task = manifest.tasks.find((candidate) => candidate.id === 'H10_template_discovery')!;
    const trial = await SUPPORTED_OFFLINE_TRIALS.get(task.oracleWorkflow)!({ task, manifest });
    const tampered = structuredClone(trial);
    tampered.finalAnswer = tampered.finalAnswer.replace(/Required points:\s*2/i, 'Required points: 3');
    tampered.transcript[tampered.transcript.length - 1].content = tampered.finalAnswer;

    expect(DETERMINISTIC_GRADERS.get('claims')!(task, tampered)).toMatchObject({
      passed: false,
      message: expect.stringMatching(/unsupported numeric claim|anchor-count claim/),
    });
  });
});
