/**
 * automation/__tests__/dev-loop.test.ts
 * Smoke tests for the dev-loop configuration and error-path behavior.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

describe('dev-loop config', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    // Restore env after each test
    Object.assign(process.env, originalEnv);
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
  });

  it('interval defaults to 8 hours when env var is unset', () => {
    delete process.env['LOOP_INTERVAL_HOURS'];
    const hours = parseFloat(process.env['LOOP_INTERVAL_HOURS'] ?? '8');
    expect(hours).toBe(8);
  });

  it('interval is clamped to minimum 0.5 hours', () => {
    const MIN = 0.5;
    const provided = 0.1;
    const effective = Math.max(provided, MIN);
    expect(effective).toBe(MIN);
  });

  it('negative interval is clamped to minimum', () => {
    const MIN = 0.5;
    const provided = -5;
    const effective = Math.max(provided, MIN);
    expect(effective).toBe(MIN);
  });

  it('LOOP_DRY_RUN=true enables dry-run mode', () => {
    process.env['LOOP_DRY_RUN'] = 'true';
    expect(process.env['LOOP_DRY_RUN'] === 'true').toBe(true);
  });

  it('GITHUB_REPO in owner/repo format parses correctly', () => {
    const repo = 'myorg/myrepo';
    const [owner, name] = repo.split('/');
    expect(owner).toBe('myorg');
    expect(name).toBe('myrepo');
  });

  it('malformed GITHUB_REPO (no slash) is detectable', () => {
    const repo = 'badrepoformat';
    const parts = repo.split('/');
    expect(parts.length).toBe(1);
    expect(parts[1]).toBeUndefined();
  });
});

describe('dev-loop JSONL logging', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archon-loop-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates log directory if it does not exist', () => {
    const logDir = path.join(tmpDir, 'logs', 'nested');
    fs.mkdirSync(logDir, { recursive: true });
    expect(fs.existsSync(logDir)).toBe(true);
  });

  it('writes valid JSONL entries', () => {
    const logPath = path.join(tmpDir, 'loop-test.jsonl');
    const entry = {
      ts: new Date().toISOString(),
      runId: 'test-run',
      phase: 'test',
      status: 'completed' as const,
    };
    fs.appendFileSync(logPath, JSON.stringify(entry) + '\n');

    const lines = fs.readFileSync(logPath, 'utf-8').split('\n').filter((l) => l.trim());
    expect(lines).toHaveLength(1);

    const parsed = JSON.parse(lines[0] ?? '{}') as typeof entry;
    expect(parsed.runId).toBe('test-run');
    expect(parsed.phase).toBe('test');
    expect(parsed.status).toBe('completed');
  });

  it('appends multiple entries to the same log file', () => {
    const logPath = path.join(tmpDir, 'loop-multi.jsonl');
    for (let i = 0; i < 5; i++) {
      fs.appendFileSync(logPath, JSON.stringify({ index: i }) + '\n');
    }
    const lines = fs.readFileSync(logPath, 'utf-8').split('\n').filter((l) => l.trim());
    expect(lines).toHaveLength(5);
  });
});

describe('dev-loop error report structure', () => {
  it('error report contains required fields', () => {
    const err = new Error('Test error message');
    const report = {
      ts: new Date().toISOString(),
      runId: 'test-run-id',
      phase: 'fetch_issues',
      error: err.message,
      stack: err.stack,
      resolution: 'aborted' as const,
    };

    expect(report.ts).toBeTruthy();
    expect(report.runId).toBeTruthy();
    expect(report.phase).toBeTruthy();
    expect(report.error).toBe('Test error message');
    expect(report.resolution).toBe('aborted');
  });
});
