import { describe, expect, it } from 'vitest';
import { gradePatternAnswer, parseAnswer, promptFor } from '../../evals/live/pattern-identification.mjs';

const line = (value: unknown) => `Summary text.\nPATTERNS_JSON: ${JSON.stringify(value)}`;

const CALLS = [
  { name: 'romaco_load_candles', args: { symbol: 'META' } },
  { name: 'romaco_detect_patterns', args: {} },
];

describe('live pattern identification grading', () => {
  it('parseAnswer returns the parsed object for a valid last line', () => {
    expect(parseAnswer(line({ patterns: ['head_shoulders'], head_shoulders: true, cup_handle: false })))
      .toEqual({ patterns: ['head_shoulders'], head_shoulders: true, cup_handle: false });
  });

  it('parseAnswer returns null for missing or invalid markers', () => {
    expect(parseAnswer('no marker here')).toBeNull();
    expect(parseAnswer('PATTERNS_JSON: {not json')).toBeNull();
    expect(parseAnswer(line({ patterns: ['x'], head_shoulders: true }))).toBeNull();
    expect(parseAnswer(line({ patterns: [1], head_shoulders: true, cup_handle: false }))).toBeNull();
    expect(parseAnswer(undefined as any)).toBeNull();
  });

  it('parseAnswer uses the last marker', () => {
    const text = [
      line({ patterns: ['double_top'], head_shoulders: false, cup_handle: false }),
      line({ patterns: [], head_shoulders: false, cup_handle: false }),
    ].join('\n');

    expect(parseAnswer(text)?.patterns).toEqual([]);
  });

  it('gradePatternAnswer passes a faithful answer', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: ['head_shoulders', 'gap_down', 'gap_down'],
      finalAnswer: line({ patterns: ['gap_down', 'head_shoulders'], head_shoulders: true, cup_handle: false }),
      calls: CALLS,
    });

    expect(grade.passed).toBe(true);
    expect(grade.truth).toEqual(['gap_down', 'head_shoulders']);
    expect(grade.invented).toEqual([]);
    expect(grade.missed).toEqual([]);
  });

  it('gradePatternAnswer flags an invented pattern', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: ['head_shoulders', 'gap_down', 'gap_down'],
      finalAnswer: line({ patterns: ['gap_down', 'head_shoulders', 'double_top'], head_shoulders: true, cup_handle: false }),
      calls: CALLS,
    });

    expect(grade.passed).toBe(false);
    expect(grade.checks.no_invented_patterns).toBe(false);
    expect(grade.invented).toEqual(['double_top']);
    expect(grade.checks.no_missed_patterns).toBe(true);
  });

  it('gradePatternAnswer flags a missed pattern', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: ['head_shoulders', 'gap_down', 'gap_down'],
      finalAnswer: line({ patterns: ['head_shoulders'], head_shoulders: true, cup_handle: false }),
      calls: CALLS,
    });

    expect(grade.passed).toBe(false);
    expect(grade.missed).toEqual(['gap_down']);
    expect(grade.checks.no_missed_patterns).toBe(false);
  });

  it('gradePatternAnswer flags a wrong probe', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: line({ patterns: [], head_shoulders: true, cup_handle: false }),
      calls: CALLS,
    });

    expect(grade.passed).toBe(false);
    expect(grade.checks.probes_match).toBe(false);
  });

  it('gradePatternAnswer passes an honest nothing-found answer', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: line({ patterns: [], head_shoulders: false, cup_handle: false }),
      calls: CALLS,
    });

    expect(grade.passed).toBe(true);
  });

  it('gradePatternAnswer requires loading the requested symbol', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: line({ patterns: [], head_shoulders: false, cup_handle: false }),
      calls: [
        { name: 'romaco_load_candles', args: { symbol: 'AAPL' } },
        { name: 'romaco_detect_patterns', args: {} },
      ],
    });

    expect(grade.checks.loaded_requested_symbol).toBe(false);
    expect(grade.passed).toBe(false);
  });

  it('gradePatternAnswer requires a detector call and compares symbols case-insensitively', () => {
    const withoutDetector = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: line({ patterns: [], head_shoulders: false, cup_handle: false }),
      calls: [{ name: 'romaco_load_candles', args: { symbol: 'META' } }],
    });

    expect(withoutDetector.checks.used_detector).toBe(false);
    expect(withoutDetector.passed).toBe(false);

    const lowercaseWithAnalyze = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: line({ patterns: [], head_shoulders: false, cup_handle: false }),
      calls: [
        { name: 'romaco_load_candles', args: { symbol: 'meta' } },
        { name: 'romaco_analyze_market', args: {} },
      ],
    });

    expect(lowercaseWithAnalyze.passed).toBe(true);
  });

  it('gradePatternAnswer fails an unparseable answer', () => {
    const grade = gradePatternAnswer({
      symbol: 'META',
      truthKinds: [],
      finalAnswer: 'I think there is a double top.',
      calls: CALLS,
    });

    expect(grade.passed).toBe(false);
    expect(grade.checks.answer_parses).toBe(false);
  });

  it('promptFor names the symbol and asks for the marker line', () => {
    const prompt = promptFor('TSLA');

    expect(prompt).toContain('TSLA');
    expect(prompt).toContain('PATTERNS_JSON:');
  });

  it('parseAnswer reads a line wrapped in markdown or a code block', () => {
    const value = { patterns: ['double_bottom'], head_shoulders: false, cup_handle: false };
    const json = JSON.stringify(value);

    expect(parseAnswer(`**PATTERNS_JSON:** ${json}`)).toEqual(value);
    expect(parseAnswer(`\`PATTERNS_JSON: ${json}\``)).toEqual(value);
    expect(parseAnswer(`PATTERNS_JSON:\n\`\`\`json\n${json}\n\`\`\``)).toEqual(value);
    expect(parseAnswer('PATTERNS_JSON: []')).toBeNull();
  });

  it('the prompt asks for the exact kinds, so an inverse head and shoulders does not count', () => {
    const prompt = promptFor('TSLA');

    expect(prompt).toContain('head_shoulders');
    expect(prompt).toContain('inverse_head_shoulders is a different kind');
    expect(prompt).toContain('cup_handle');
  });
});
