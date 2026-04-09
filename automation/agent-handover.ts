/**
 * automation/agent-handover.ts
 *
 * Passive VLM hook for task detection.
 * Mode: passive discovery only — reads from clipboard/stdin, never controls screen.
 *
 * Emits TaskDetectedEvent consumed by task-classifier and skill-generator.
 */

import 'dotenv/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { createLogger } from '../lib/logger.js';
import { classifyTask } from './task-classifier.js';
import type { TaskClass } from './task-classifier.js';

const execFileAsync = promisify(execFile);
const log = createLogger('automation:agent-handover');

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TaskDetectedEvent {
  ts: string;
  taskName: string;
  taskClass: TaskClass;
  confidence: number;
  rawInput: string;
  source: 'clipboard' | 'stdin' | 'pipe';
}

export interface AgentHandoverConfig {
  /** Polling interval in milliseconds */
  pollIntervalMs: number;
  /** Minimum confidence to emit an event */
  minConfidence: number;
  /** Suppress duplicate events within this window (ms) */
  dedupeWindowMs: number;
}

const DEFAULT_CONFIG: AgentHandoverConfig = {
  pollIntervalMs: 5_000,
  minConfidence: 0.5,
  dedupeWindowMs: 30_000,
};

// ─── Clipboard reader (macOS / Linux) ────────────────────────────────────────

async function readClipboard(): Promise<string | null> {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('pbpaste');
      return stdout.trim() || null;
    } else if (process.platform === 'linux') {
      const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-o']);
      return stdout.trim() || null;
    }
    return null;
  } catch {
    return null;
  }
}

// ─── AgentHandover class ──────────────────────────────────────────────────────

export class AgentHandover extends EventEmitter {
  private readonly config: AgentHandoverConfig;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private lastClipboard = '';
  private lastEventTs = 0;
  private running = false;

  constructor(config: Partial<AgentHandoverConfig> = {}) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Start passive monitoring.
   * Emits 'task_detected' events when a classifiable task is found.
   */
  start(): void {
    if (this.running) {
      log.warn('AgentHandover already running');
      return;
    }

    this.running = true;
    log.info('AgentHandover started (passive mode)', {
      pollIntervalMs: this.config.pollIntervalMs,
      minConfidence: this.config.minConfidence,
    });

    this.intervalHandle = setInterval(() => {
      void this.poll();
    }, this.config.pollIntervalMs);
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.running = false;
    log.info('AgentHandover stopped');
  }

  /**
   * Manually submit text for classification (e.g. from stdin pipe).
   */
  async submit(text: string, source: 'stdin' | 'pipe' = 'stdin'): Promise<TaskDetectedEvent | null> {
    return this.processText(text, source);
  }

  private async poll(): Promise<void> {
    const clipboard = await readClipboard();
    if (!clipboard || clipboard === this.lastClipboard) return;

    this.lastClipboard = clipboard;
    await this.processText(clipboard, 'clipboard');
  }

  private async processText(
    text: string,
    source: 'clipboard' | 'stdin' | 'pipe'
  ): Promise<TaskDetectedEvent | null> {
    if (!text.trim()) return null;

    // Dedupe: skip if a similar event was emitted very recently
    const now = Date.now();
    if (now - this.lastEventTs < this.config.dedupeWindowMs) {
      log.debug('Deduped event within window', { dedupeWindowMs: this.config.dedupeWindowMs });
      return null;
    }

    try {
      const result = await classifyTask(text);

      if (result.confidence < this.config.minConfidence) {
        log.debug('Below confidence threshold — skipping', {
          label: result.label,
          confidence: result.confidence,
          minConfidence: this.config.minConfidence,
        });
        return null;
      }

      if (result.label === 'noise') {
        log.debug('Noise classified — skipping');
        return null;
      }

      const event: TaskDetectedEvent = {
        ts: new Date().toISOString(),
        taskName: deriveTaskName(text, result.label),
        taskClass: result.label,
        confidence: result.confidence,
        rawInput: text.substring(0, 500),
        source,
      };

      this.lastEventTs = now;
      log.info('TaskDetectedEvent emitted', {
        taskName: event.taskName,
        taskClass: event.taskClass,
        confidence: event.confidence,
        source,
      });

      this.emit('task_detected', event);
      return event;
    } catch (err) {
      log.error('Error processing text in AgentHandover', { error: String(err) });
      return null;
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function deriveTaskName(text: string, taskClass: TaskClass): string {
  // Extract a concise name from the first meaningful line
  const firstLine = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 3 && l.length < 120);

  if (firstLine) {
    // Truncate and sanitize
    return `${taskClass}:${firstLine.substring(0, 60).replace(/[^\w\s-]/g, '').trim()}`;
  }

  return `${taskClass}:${Date.now()}`;
}

// ─── Standalone mode ──────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('agent-handover.ts') || process.argv[1]?.endsWith('agent-handover.js')) {
  const handover = new AgentHandover({
    pollIntervalMs: 5_000,
    minConfidence: 0.5,
  });

  handover.on('task_detected', (event: TaskDetectedEvent) => {
    process.stdout.write(JSON.stringify(event) + '\n');
  });

  handover.start();

  process.on('SIGINT', () => {
    handover.stop();
    process.exit(0);
  });
}
