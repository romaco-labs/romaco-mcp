import { describe, expect, it } from 'vitest';
import { citesPrice, gradeVisibleAnswer, parseVisibleAnswer, visiblePrompt } from '../../evals/live/visible-studies.mjs';

const both = [
  { name: 'romaco_get_visible_candles', args: { study: 'head_shoulders' } },
  { name: 'romaco_get_visible_candles', args: { study: 'cup_handle' } },
];
const reads = [{ operation: 'getContext' }, { operation: 'getContext' }];
const line = (value: unknown) => `VISIBLE_JSON: ${JSON.stringify(value)}`;
const cup = { head_shoulders: null, cup_handle: { anchorPrice: 245.50999450683594 } };
const cupAnswer = (price: string) => `Cup bottom at ${price}.\n${line({ head_shoulders: false, cup_handle: true })}`;

describe('live visible studies grading', () => {
  it('parses the answer line and rejects a missing or partial one', () => {
    expect(parseVisibleAnswer(line({ head_shoulders: true, cup_handle: false }))).toEqual({ head_shoulders: true, cup_handle: false });
    expect(parseVisibleAnswer('no line')).toBeNull();
    expect(parseVisibleAnswer(line({ head_shoulders: true }))).toBeNull();
    expect(parseVisibleAnswer('VISIBLE_JSON: {broken')).toBeNull();
  });

  it('passes a grounded answer in English and Spanish number formats', () => {
    for (const price of ['245.51', '245,51', '$245.51', 'about 245.5']) {
      const grade = gradeVisibleAnswer({ truth: cup, finalAnswer: cupAnswer(price), calls: both, chartCalls: reads });
      expect(grade.passed, price).toBe(true);
    }
  });

  it('reads thousands separators in both conventions', () => {
    const truth = { head_shoulders: { anchorPrice: 84840.25 }, cup_handle: null };
    for (const price of ['84,840.25', '84.840,25', '84840.25']) {
      const finalAnswer = `Head at ${price}.\n${line({ head_shoulders: true, cup_handle: false })}`;
      expect(gradeVisibleAnswer({ truth, finalAnswer, calls: both, chartCalls: reads }).passed, price).toBe(true);
    }
  });

  it('fails a found pattern whose key anchor is not cited', () => {
    const grade = gradeVisibleAnswer({ truth: cup, finalAnswer: cupAnswer('250.00'), calls: both, chartCalls: reads });
    expect(grade.checks.cites_key_anchor).toBe(false);
    expect(grade.passed).toBe(false);
  });

  it('fails a wrong verdict, a skipped study and any chart write', () => {
    const none = { head_shoulders: null, cup_handle: null };
    const no = line({ head_shoulders: false, cup_handle: false });
    expect(gradeVisibleAnswer({ truth: none, finalAnswer: no, calls: both, chartCalls: reads }).passed).toBe(true);
    expect(gradeVisibleAnswer({
      truth: none, finalAnswer: line({ head_shoulders: true, cup_handle: false }), calls: both, chartCalls: reads,
    }).checks.verdicts_match).toBe(false);
    expect(gradeVisibleAnswer({ truth: none, finalAnswer: no, calls: [both[0]], chartCalls: reads }).checks.ran_both_studies).toBe(false);
    expect(gradeVisibleAnswer({
      truth: none, finalAnswer: no, calls: both, chartCalls: [...reads, { operation: 'replaceDrawingGroup' }],
    }).checks.no_chart_write).toBe(false);
  });

  it('asks in the requested language', () => {
    expect(visiblePrompt('es')).toContain('taza con asa');
    expect(visiblePrompt('en')).toContain('cup with handle');
  });

  it('citesPrice reads English and Spanish number formats', () => {
    expect(citesPrice('head at 163.680 on the close', 163.68)).toBe(true);
    expect(citesPrice('fondo en 245,51.', 245.51)).toBe(true);
    expect(citesPrice('bottom near 245.5', 245.51)).toBe(true);
    expect(citesPrice('at 1,234.56', 1234.56)).toBe(true);
    expect(citesPrice('en 1.234,56', 1234.56)).toBe(true);
    expect(citesPrice('bottom at 244.9', 245.51)).toBe(false);
  });

  it('citesPrice does not read a date as a price', () => {
    expect(citesPrice('the low came on 2026-03-30', 30)).toBe(false);
    expect(citesPrice('the low came on 2026-03-30', 2026)).toBe(false);
  });

  it('parseVisibleAnswer reads a line wrapped in markdown', () => {
    expect(parseVisibleAnswer('**VISIBLE_JSON:** `{"head_shoulders":false,"cup_handle":true}`'))
      .toEqual({ head_shoulders: false, cup_handle: true });
  });
});
