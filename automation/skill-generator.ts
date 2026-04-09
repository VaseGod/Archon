/**
 * automation/skill-generator.ts
 *
 * Observes TaskDetectedEvents and auto-generates SKILL.md files when
 * a task pattern is seen at least MIN_OCCURRENCES times.
 *
 * Pattern state is persisted to /logs/skill-patterns.jsonl.
 * Generated skills are written to /skills/{task-name}.md.
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../lib/logger.js';
import type { TaskClass } from './task-classifier.js';
import type { TaskDetectedEvent } from './agent-handover.js';

const log = createLogger('automation:skill-generator');

// ─── Config ───────────────────────────────────────────────────────────────────

const MIN_OCCURRENCES = 3;
const PATTERNS_LOG = path.resolve(process.env['LOG_DIR'] ?? './logs', 'skill-patterns.jsonl');
const SKILLS_DIR = path.resolve('./skills');

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TaskPattern {
  taskName: string;
  taskClass: TaskClass;
  occurrences: number;
  firstSeen: string;
  lastSeen: string;
  exampleInputs: string[];
  skillGenerated: boolean;
}

interface PatternStore {
  [key: string]: TaskPattern;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function ensureDirectories(): void {
  fs.mkdirSync(path.dirname(PATTERNS_LOG), { recursive: true });
  fs.mkdirSync(SKILLS_DIR, { recursive: true });
}

function loadPatterns(): PatternStore {
  if (!fs.existsSync(PATTERNS_LOG)) return {};

  const lines = fs.readFileSync(PATTERNS_LOG, 'utf-8')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  const store: PatternStore = {};
  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as TaskPattern;
      if (entry.taskName) {
        store[entry.taskName] = entry;
      }
    } catch {
      // Malformed line — skip
    }
  }
  return store;
}

function savePatterns(store: PatternStore): void {
  ensureDirectories();
  const lines = Object.values(store)
    .map((p) => JSON.stringify(p))
    .join('\n');
  fs.writeFileSync(PATTERNS_LOG, lines + '\n', 'utf-8');
}

// ─── Skill markdown generation ────────────────────────────────────────────────

function generateSkillMarkdown(pattern: TaskPattern): string {
  const now = new Date().toISOString();
  const safeName = pattern.taskName.replace(/[^a-z0-9-_]/gi, '-').toLowerCase();

  return `---
name: ${safeName}
version: 1.0.0
task_class: ${pattern.taskClass}
generated_at: ${now}
occurrences: ${pattern.occurrences}
auto_generated: true
---

# Skill: ${pattern.taskName}

Auto-generated skill definition based on ${pattern.occurrences} observed occurrences.

## Context Injection

When this skill is active:
- Task class: \`${pattern.taskClass}\`
- First observed: ${pattern.firstSeen}
- Last observed: ${pattern.lastSeen}

## Tool Allowlist

<!-- Populate based on which tools were used during observed task executions -->
- All tools permitted for task class \`${pattern.taskClass}\`

## Tool Denylist

- No DELETE operations without \`confirm: true\`
- No destructive filesystem operations

## Max Token Budget

- Per tool call: 4,096 tokens
- Total skill execution: 32,768 tokens

## Example Inputs

${pattern.exampleInputs.slice(0, 3).map((ex, i) => `### Example ${i + 1}\n\`\`\`\n${ex.substring(0, 200)}\n\`\`\``).join('\n\n')}

## Dangerous-Action Guardrails

- Abort if confidence < 0.6
- Never run without at least one successful dry-run in this session
- Log all actions to structured JSONL before execution
`;
}

// ─── Public API ───────────────────────────────────────────────────────────────

export class SkillGenerator {
  private store: PatternStore;

  constructor() {
    ensureDirectories();
    this.store = loadPatterns();
    log.info('SkillGenerator initialized', {
      existingPatterns: Object.keys(this.store).length,
      patternsLog: PATTERNS_LOG,
      skillsDir: SKILLS_DIR,
    });
  }

  /**
   * Observe a TaskDetectedEvent. If the pattern reaches MIN_OCCURRENCES,
   * auto-generate a SKILL.md file.
   */
  observe(event: TaskDetectedEvent): void {
    const key = `${event.taskClass}:${event.taskName}`;
    const now = new Date().toISOString();

    const existing = this.store[key];

    if (existing) {
      existing.occurrences++;
      existing.lastSeen = now;
      if (existing.exampleInputs.length < 5) {
        existing.exampleInputs.push(event.rawInput.substring(0, 300));
      }

      log.debug('Pattern occurrence updated', {
        taskName: event.taskName,
        occurrences: existing.occurrences,
      });

      if (existing.occurrences >= MIN_OCCURRENCES && !existing.skillGenerated) {
        this.generateSkill(key, existing);
      }
    } else {
      this.store[key] = {
        taskName: event.taskName,
        taskClass: event.taskClass,
        occurrences: 1,
        firstSeen: now,
        lastSeen: now,
        exampleInputs: [event.rawInput.substring(0, 300)],
        skillGenerated: false,
      };

      log.info('New task pattern observed', { taskName: event.taskName, taskClass: event.taskClass });
    }

    savePatterns(this.store);
  }

  private generateSkill(key: string, pattern: TaskPattern): void {
    const safeName = pattern.taskName.replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
    const skillPath = path.join(SKILLS_DIR, `${safeName}.md`);
    const markdown = generateSkillMarkdown(pattern);

    fs.writeFileSync(skillPath, markdown, 'utf-8');
    pattern.skillGenerated = true;

    log.info('Skill auto-generated', {
      taskName: pattern.taskName,
      skillPath,
      occurrences: pattern.occurrences,
    });
  }

  getPatterns(): PatternStore {
    return { ...this.store };
  }

  getStats(): { total: number; generated: number; pending: number } {
    const values = Object.values(this.store);
    const generated = values.filter((p) => p.skillGenerated).length;
    return { total: values.length, generated, pending: values.length - generated };
  }
}
