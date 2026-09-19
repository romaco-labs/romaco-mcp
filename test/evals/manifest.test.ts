import { describe, expect, it } from 'vitest';
import {
  EXPECTED_EVAL_COUNTS,
  loadEvalManifest,
  validateEvalManifest,
} from '../../evals/manifest.mjs';

describe('agent eval manifest', () => {
  it('defines exactly 30 valid tasks across required splits and categories', () => {
    const summary = validateEvalManifest();
    expect(summary).toMatchObject({
      total: 30,
      bySplit: { dev: 21, heldout: 9 },
      byCategory: {
        headless: 10,
        live: 8,
        'state-recovery': 7,
        approval: 3,
        degraded: 2,
      },
      runnable: 28,
      planned: 2,
      graderCount: 13,
      fixtureCount: 16,
    });
    expect(EXPECTED_EVAL_COUNTS.total).toBe(30);
  });

  it('keeps all task IDs and oracle workflow IDs unique', () => {
    const { tasks } = loadEvalManifest();
    expect(new Set(tasks.map((task) => task.id)).size).toBe(30);
    expect(new Set(tasks.map((task) => task.oracleWorkflow)).size).toBe(30);
  });

  it('rejects duplicate tasks instead of silently skewing metrics', () => {
    const manifest = loadEvalManifest();
    manifest.tasks[1] = { ...manifest.tasks[1], id: manifest.tasks[0].id };
    expect(() => validateEvalManifest(manifest)).toThrow(/duplicate task id/);
  });

  it('rejects missing grader and fixture references', () => {
    const manifest = loadEvalManifest();
    manifest.tasks[0] = {
      ...manifest.tasks[0],
      fixtureRefs: ['missing-fixture'],
      graderRefs: ['missing-grader', 'budget'],
    };
    expect(() => validateEvalManifest(manifest)).toThrow(/unknown fixture/);
    expect(() => validateEvalManifest(manifest)).toThrow(/unknown grader/);
  });

  it('rejects runnable tasks backed by planned graders', () => {
    const manifest = loadEvalManifest();
    manifest.graders.find((grader) => grader.id === 'claims').status = 'planned';
    manifest.tasks[0] = { ...manifest.tasks[0], graderRefs: ['claims', 'budget'] };
    expect(() => validateEvalManifest(manifest)).toThrow(/references non-runnable grader: claims/);
  });

  it('requires precise blockers only on planned tasks', () => {
    const missing = loadEvalManifest();
    const plannedIndex = missing.tasks.findIndex((task) => task.status === 'planned');
    missing.tasks[plannedIndex] = { ...missing.tasks[plannedIndex], plannedReason: '' };
    expect(() => validateEvalManifest(missing)).toThrow(/needs a precise plannedReason/);

    const runnable = loadEvalManifest();
    const runnableIndex = runnable.tasks.findIndex((task) => task.status === 'runnable');
    runnable.tasks[runnableIndex] = { ...runnable.tasks[runnableIndex], plannedReason: 'not allowed here' };
    expect(() => validateEvalManifest(runnable)).toThrow(/must not declare plannedReason/);
  });
});
