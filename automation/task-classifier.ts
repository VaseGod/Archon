/**
 * automation/task-classifier.ts
 *
 * 8-class task taxonomy classifier.
 * Input:  string (screen OCR text or clipboard content)
 * Output: { label: TaskClass, confidence: number }
 *
 * Strategy (no external API):
 *  1. Keyword heuristic pass (fast, deterministic)
 *  2. If heuristic confidence < threshold → delegate to local Ollama for
 *     structured classification (offline-capable, no cloud calls)
 *  3. Returns highest-confidence result
 */

import 'dotenv/config';
import { createLogger } from '../lib/logger.js';

const log = createLogger('automation:task-classifier');

// ─── Types ────────────────────────────────────────────────────────────────────

export const TASK_CLASSES = [
  'code_write',
  'code_review',
  'bug_fix',
  'test_run',
  'doc_update',
  'comms',
  'research',
  'noise',
] as const;

export type TaskClass = (typeof TASK_CLASSES)[number];

export interface ClassificationResult {
  label: TaskClass;
  confidence: number;
  method: 'heuristic' | 'llm' | 'fallback';
}

// ─── Keyword heuristic rules ─────────────────────────────────────────────────

interface HeuristicRule {
  label: TaskClass;
  keywords: string[];
  patterns: RegExp[];
  weight: number;
}

const HEURISTIC_RULES: HeuristicRule[] = [
  {
    label: 'code_write',
    keywords: ['implement', 'scaffold', 'create function', 'write code', 'add feature', 'new component', 'build', 'develop'],
    patterns: [/\bfn\b/, /\bimpl\b/, /\bfunction\s+\w+\(/, /\bclass\s+\w+/, /TODO:\s*implement/i],
    weight: 1.0,
  },
  {
    label: 'code_review',
    keywords: ['review', 'pull request', 'pr #', 'lgtm', 'approve', 'diff', 'changes look', 'feedback on'],
    patterns: [/\bPR\s*#\d+/, /\bgit diff\b/, /\bcode review\b/i, /\breview:\s/i],
    weight: 1.0,
  },
  {
    label: 'bug_fix',
    keywords: ['fix', 'bug', 'error', 'crash', 'exception', 'traceback', 'undefined', 'null pointer', 'regression', 'broken'],
    patterns: [/\berror:\s/i, /\bfailed\b/, /\bTypeError\b/, /\bStackTrace\b/, /fix\s+#\d+/i, /\bsegfault\b/],
    weight: 1.1,
  },
  {
    label: 'test_run',
    keywords: ['test', 'jest', 'pytest', 'spec', 'passing', 'failing', 'coverage', 'assertion', 'describe(', 'it(', 'expect('],
    patterns: [/\d+ (tests?|specs?)\s+(passed|failed)/i, /\bcoverage:\s*\d+%/, /\bnpm test\b/, /\bpytest\b/],
    weight: 1.0,
  },
  {
    label: 'doc_update',
    keywords: ['readme', 'documentation', 'docs', 'changelog', 'update docs', 'api reference', 'comment', 'docstring', 'markdown'],
    patterns: [/\.md\b/, /\bREADME\b/, /\bCHANGELOG\b/, /\bdocstring\b/i, /\bjsdoc\b/i],
    weight: 0.9,
  },
  {
    label: 'comms',
    keywords: ['slack', 'email', 'message', 'meeting', 'standup', 'sync', 'dm', 'reply', 'ping', 'notify', '@here', '@channel'],
    patterns: [/\bSlack\b/, /\bSubject:\s/i, /\bCC:\s/i, /\bTo:\s/i, /\bmeeting\s+(at|in|@)/i],
    weight: 0.9,
  },
  {
    label: 'research',
    keywords: ['research', 'investigate', 'explore', 'look into', 'analyze', 'compare', 'benchmark', 'evaluate', 'survey'],
    patterns: [/\bhow does\b/i, /\bwhat is\b/i, /\bwhy does\b/i, /\bstack overflow\b/i, /\bpaper\b/i],
    weight: 0.85,
  },
  {
    label: 'noise',
    keywords: [],
    patterns: [],
    weight: 0.1, // Only wins if nothing else matches
  },
];

const HEURISTIC_CONFIDENCE_THRESHOLD = 0.65;

// ─── Keyword scoring ──────────────────────────────────────────────────────────

function scoreHeuristic(text: string): ClassificationResult {
  const lower = text.toLowerCase();
  const scores: Map<TaskClass, number> = new Map();

  for (const label of TASK_CLASSES) {
    scores.set(label, 0);
  }

  for (const rule of HEURISTIC_RULES) {
    let hits = 0;

    for (const kw of rule.keywords) {
      if (lower.includes(kw)) hits++;
    }

    for (const pat of rule.patterns) {
      if (pat.test(text)) hits += 1.5; // patterns carry more weight
    }

    if (hits > 0) {
      const current = scores.get(rule.label) ?? 0;
      scores.set(rule.label, current + hits * rule.weight);
    }
  }

  // Always give noise a base score so it can win on empty inputs
  scores.set('noise', (scores.get('noise') ?? 0) + 0.1);

  // Normalize to confidence [0,1]
  const total = Array.from(scores.values()).reduce((a, b) => a + b, 0);
  const best = Array.from(scores.entries()).sort((a, b) => b[1] - a[1])[0];

  if (!best || total === 0) {
    return { label: 'noise', confidence: 1.0, method: 'fallback' };
  }

  const [label, rawScore] = best;
  const confidence = Math.min(rawScore / Math.max(total * 0.6, 1), 1.0);

  return { label, confidence, method: 'heuristic' };
}

// ─── LLM fallback (Ollama) ────────────────────────────────────────────────────

async function classifyWithLlm(text: string): Promise<ClassificationResult> {
  const ollamaHost = process.env['OLLAMA_HOST'] ?? 'http://localhost:11434';
  const model = process.env['OLLAMA_MODEL'] ?? 'glm-5.1:q4_k_m';

  const prompt = `Classify the following text into exactly one of these task classes:
${TASK_CLASSES.join(' | ')}

Definitions:
- code_write: writing new code or implementing features
- code_review: reviewing someone else's code or pull request
- bug_fix: debugging, fixing errors, handling exceptions
- test_run: running tests, checking coverage, CI results
- doc_update: updating documentation, README, changelogs, comments
- comms: emails, Slack messages, meetings, notifications
- research: investigating, exploring, benchmarking, studying
- noise: unclear, irrelevant, or empty content

Text to classify:
"""
${text.substring(0, 500)}
"""

Respond with JSON only: {"label": "<class>", "confidence": <0.0-1.0>}`;

  try {
    const response = await fetch(`${ollamaHost}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, format: 'json' }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) throw new Error(`Ollama returned ${response.status}`);

    const data = await response.json() as { response: string };
    const parsed = JSON.parse(data.response) as { label: string; confidence: number };

    if (!TASK_CLASSES.includes(parsed.label as TaskClass)) {
      throw new Error(`Unknown label from LLM: ${parsed.label}`);
    }

    log.debug('LLM classification result', { label: parsed.label, confidence: parsed.confidence });
    return {
      label: parsed.label as TaskClass,
      confidence: Math.max(0, Math.min(1, parsed.confidence)),
      method: 'llm',
    };
  } catch (err) {
    log.warn('LLM classifier unavailable, using heuristic result', { error: String(err) });
    throw err;
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Classify input text into one of 8 task classes.
 * Uses a keyword heuristic first; falls back to local Ollama if confidence is low.
 */
export async function classifyTask(text: string): Promise<ClassificationResult> {
  if (!text || text.trim().length === 0) {
    return { label: 'noise', confidence: 1.0, method: 'fallback' };
  }

  const heuristic = scoreHeuristic(text);
  log.debug('Heuristic classification', { label: heuristic.label, confidence: heuristic.confidence });

  if (heuristic.confidence >= HEURISTIC_CONFIDENCE_THRESHOLD) {
    log.info('Task classified via heuristic', { label: heuristic.label, confidence: heuristic.confidence });
    return heuristic;
  }

  // Low-confidence → try LLM
  try {
    const llmResult = await classifyWithLlm(text);
    log.info('Task classified via LLM', { label: llmResult.label, confidence: llmResult.confidence });
    return llmResult;
  } catch {
    // LLM unavailable — return best heuristic result
    log.info('Task classified via heuristic (LLM fallback)', {
      label: heuristic.label,
      confidence: heuristic.confidence,
    });
    return { ...heuristic, method: 'fallback' };
  }
}
