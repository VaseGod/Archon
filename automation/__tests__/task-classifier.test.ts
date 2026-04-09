/**
 * automation/__tests__/task-classifier.test.ts
 * Smoke tests for the 8-class task classifier.
 */

import { classifyTask, TASK_CLASSES } from '../task-classifier.js';
import type { TaskClass } from '../task-classifier.js';

// Disable LLM fallback during tests — we only validate heuristic layer
beforeEach(() => {
  process.env['OLLAMA_HOST'] = 'http://localhost:0'; // unreachable → forces heuristic fallback
});

afterEach(() => {
  delete process.env['OLLAMA_HOST'];
});

describe('classifyTask()', () => {
  it('returns a valid TaskClass for every input', async () => {
    const result = await classifyTask('fix the null pointer bug in login.ts');
    expect(TASK_CLASSES).toContain(result.label);
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });

  it('returns noise for empty input', async () => {
    const result = await classifyTask('');
    expect(result.label).toBe('noise');
    expect(result.confidence).toBe(1.0);
    expect(result.method).toBe('fallback');
  });

  it('returns noise for whitespace-only input', async () => {
    const result = await classifyTask('   \n\t  ');
    expect(result.label).toBe('noise');
  });

  describe('representative inputs for each class', () => {
    const testCases: Array<{ input: string; expected: TaskClass }> = [
      {
        expected: 'bug_fix',
        input: 'TypeError: Cannot read properties of null\nfix bug in auth middleware causing crash',
      },
      {
        expected: 'code_write',
        input: 'implement the new payment service component with TypeScript class and interface',
      },
      {
        expected: 'code_review',
        input: 'PR #142 — please review my changes to the database layer. LGTM on the tests.',
      },
      {
        expected: 'test_run',
        input: '42 tests passed, 3 tests failed. Coverage: 78%. Running: jest --coverage',
      },
      {
        expected: 'doc_update',
        input: 'Update README.md with new API reference and changelog for v2.0',
      },
      {
        expected: 'comms',
        input: 'From: alice@example.com\nSubject: Sync meeting at 3pm\nCC: team@example.com',
      },
      {
        expected: 'research',
        input: 'Research and benchmark different vector databases. Investigate Qdrant vs Weaviate performance.',
      },
    ];

    for (const { input, expected } of testCases) {
      it(`classifies "${expected}" correctly`, async () => {
        const result = await classifyTask(input);
        expect(result.label).toBe(expected);
        expect(result.confidence).toBeGreaterThan(0);
      });
    }
  });

  it('confidence is higher for unambiguous inputs', async () => {
    const clear = await classifyTask(
      'TypeError: Cannot read property of undefined at line 42. Fix the null pointer exception.'
    );
    const ambiguous = await classifyTask('thing happened');
    expect(clear.confidence).toBeGreaterThan(ambiguous.confidence);
  });

  it('method is heuristic or fallback (no LLM during tests)', async () => {
    const result = await classifyTask('implement new feature for user authentication');
    expect(['heuristic', 'fallback']).toContain(result.method);
  });
});
