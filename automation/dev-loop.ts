/**
 * automation/dev-loop.ts
 *
 * Async dev loop: GitHub issues → triage → code → lint → commit → push.
 * Entry point for `npm run loop:start`.
 *
 * Flow:
 *   1. Fetch open GitHub issues from GITHUB_REPO
 *   2. Classify each issue via task-classifier
 *   3. For code_write / bug_fix issues: generate a stub implementation
 *   4. Run ESLint (npm run lint)
 *   5. git commit + push via simple-git
 *   6. Log progress to /logs/loop-{timestamp}.jsonl
 *   7. Wait for configured interval, repeat
 *
 * Never silently continues on error — always emits a structured error report.
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Octokit } from '@octokit/rest';
import { simpleGit } from 'simple-git';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createLogger } from '../lib/logger.js';
import { classifyTask } from './task-classifier.js';
import type { TaskClass } from './task-classifier.js';

const execFileAsync = promisify(execFile);
const log = createLogger('automation:dev-loop');

// ─── Config ───────────────────────────────────────────────────────────────────

const MIN_INTERVAL_HOURS = 0.5;
const DEFAULT_INTERVAL_HOURS = 8;
const LOG_DIR = path.resolve(process.env['LOG_DIR'] ?? './logs');

interface LoopConfig {
  githubToken: string;
  githubRepo: string;
  intervalHours: number;
  logDir: string;
  dryRun: boolean;
}

function getLoopConfig(): LoopConfig {
  const githubToken = process.env['GITHUB_TOKEN'] ?? '';
  const githubRepo = process.env['GITHUB_REPO'] ?? '';

  let intervalHours = parseFloat(process.env['LOOP_INTERVAL_HOURS'] ?? String(DEFAULT_INTERVAL_HOURS));
  if (isNaN(intervalHours) || intervalHours < MIN_INTERVAL_HOURS) {
    log.warn('LOOP_INTERVAL_HOURS below minimum — clamping', {
      provided: intervalHours,
      minimum: MIN_INTERVAL_HOURS,
    });
    intervalHours = MIN_INTERVAL_HOURS;
  }

  return {
    githubToken,
    githubRepo,
    intervalHours,
    logDir: LOG_DIR,
    dryRun: process.env['LOOP_DRY_RUN'] === 'true',
  };
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface LoopProgress {
  ts: string;
  runId: string;
  phase: string;
  issueNumber?: number;
  issueTitle?: string;
  taskClass?: TaskClass;
  status: 'started' | 'completed' | 'skipped' | 'error';
  error?: string;
  meta?: Record<string, unknown>;
}

export interface ErrorReport {
  ts: string;
  runId: string;
  phase: string;
  error: string;
  stack?: string;
  issueNumber?: number;
  resolution: 'aborted' | 'retryable';
}

// ─── Logging ──────────────────────────────────────────────────────────────────

function createRunLogger(runId: string): {
  write: (entry: LoopProgress) => void;
  logPath: string;
} {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, `loop-${runId}.jsonl`);

  return {
    logPath,
    write: (entry: LoopProgress) => {
      fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf-8');
    },
  };
}

function buildErrorReport(runId: string, phase: string, err: unknown, issueNumber?: number): ErrorReport {
  const error = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  return {
    ts: new Date().toISOString(),
    runId,
    phase,
    error,
    ...(stack ? { stack } : {}),
    ...(issueNumber !== undefined ? { issueNumber } : {}),
    resolution: 'aborted',
  };
}

// ─── GitHub helpers ───────────────────────────────────────────────────────────

interface GithubIssue {
  number: number;
  title: string;
  body: string | null;
  labels: Array<{ name: string }>;
  html_url: string;
}

async function fetchOpenIssues(octokit: Octokit, owner: string, repo: string): Promise<GithubIssue[]> {
  const response = await octokit.issues.listForRepo({
    owner,
    repo,
    state: 'open',
    per_page: 20,
    sort: 'updated',
  });

  return response.data.map((issue) => ({
    number: issue.number,
    title: issue.title,
    body: issue.body ?? null,
    labels: (issue.labels as Array<{ name?: string }>).map((l) => ({ name: l.name ?? '' })),
    html_url: issue.html_url,
  }));
}

// ─── Code generation stub ─────────────────────────────────────────────────────

function generateCodeStub(issue: GithubIssue, taskClass: TaskClass): string {
  const safeTitle = issue.title.replace(/[^\w\s]/g, '').trim().replace(/\s+/g, '_').toLowerCase();
  const filename = `src/generated/${safeTitle}_${issue.number}.ts`;

  const stub = `/**
 * Auto-generated stub for GitHub issue #${issue.number}
 * Title: ${issue.title}
 * Task class: ${taskClass}
 * Generated at: ${new Date().toISOString()}
 *
 * TODO: Implement the logic described in: ${issue.html_url}
 */

export function stub_issue_${issue.number}(): void {
  // Issue: ${issue.title}
  // Class: ${taskClass}
  throw new Error('Not implemented — see issue #${issue.number}');
}
`;

  return JSON.stringify({ filename, content: stub });
}

// ─── Lint ─────────────────────────────────────────────────────────────────────

async function runLint(cwd: string): Promise<{ passed: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      'node',
      ['node_modules/.bin/eslint', '.', '--ext', '.ts', '--max-warnings', '0'],
      { cwd }
    );
    return { passed: true, output: stdout + stderr };
  } catch (err) {
    const output = err instanceof Error ? err.message : String(err);
    return { passed: false, output };
  }
}

// ─── Single loop run ──────────────────────────────────────────────────────────

async function runOnce(config: LoopConfig): Promise<void> {
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const runLog = createRunLogger(runId);

  log.info('Dev loop run started', { runId, dryRun: config.dryRun, logPath: runLog.logPath });

  // Validate GitHub credentials
  if (!config.githubToken || !config.githubRepo) {
    const report = buildErrorReport(runId, 'init', new Error(
      'GITHUB_TOKEN and GITHUB_REPO must be set. Run: cp .env.example .env and fill them in.'
    ));
    log.error('Dev loop aborted — missing GitHub config', { report });
    runLog.write({
      ts: report.ts, runId, phase: 'init', status: 'error',
      error: report.error,
    });
    return;
  }

  const [owner, repo] = config.githubRepo.split('/');
  if (!owner || !repo) {
    throw new Error(`GITHUB_REPO must be in format owner/repo, got: ${config.githubRepo}`);
  }

  const octokit = new Octokit({ auth: config.githubToken });
  const git = simpleGit();

  // ── Phase 1: Fetch issues ────────────────────────────────────────────────

  runLog.write({ ts: new Date().toISOString(), runId, phase: 'fetch_issues', status: 'started' });

  let issues: GithubIssue[];
  try {
    issues = await fetchOpenIssues(octokit, owner, repo);
    log.info('Fetched open issues', { count: issues.length });
    runLog.write({
      ts: new Date().toISOString(), runId, phase: 'fetch_issues', status: 'completed',
      meta: { issueCount: issues.length },
    });
  } catch (err) {
    const report = buildErrorReport(runId, 'fetch_issues', err);
    log.error('Failed to fetch GitHub issues — aborting', { report });
    runLog.write({ ts: report.ts, runId, phase: 'fetch_issues', status: 'error', error: report.error });
    return;
  }

  if (issues.length === 0) {
    log.info('No open issues found — nothing to do');
    return;
  }

  // ── Phase 2: Classify + triage ───────────────────────────────────────────

  const actionableClasses: TaskClass[] = ['code_write', 'bug_fix'];

  for (const issue of issues) {
    const issueText = `${issue.title}\n${issue.body ?? ''}`;

    runLog.write({
      ts: new Date().toISOString(), runId, phase: 'classify',
      issueNumber: issue.number, issueTitle: issue.title, status: 'started',
    });

    let classification;
    try {
      classification = await classifyTask(issueText);
    } catch (err) {
      const report = buildErrorReport(runId, 'classify', err, issue.number);
      log.error('Classification failed — skipping issue', { issueNumber: issue.number, report });
      runLog.write({
        ts: report.ts, runId, phase: 'classify',
        issueNumber: issue.number, status: 'error', error: report.error,
      });
      continue;
    }

    log.info('Issue classified', {
      issueNumber: issue.number,
      label: classification.label,
      confidence: classification.confidence,
    });

    runLog.write({
      ts: new Date().toISOString(), runId, phase: 'classify',
      issueNumber: issue.number, issueTitle: issue.title, taskClass: classification.label,
      status: 'completed', meta: { confidence: classification.confidence },
    });

    if (!actionableClasses.includes(classification.label)) {
      log.info('Issue is not actionable — skipping', {
        issueNumber: issue.number,
        label: classification.label,
      });
      runLog.write({
        ts: new Date().toISOString(), runId, phase: 'generate',
        issueNumber: issue.number, status: 'skipped',
        meta: { reason: `Task class '${classification.label}' is not in the actionable list` },
      });
      continue;
    }

    // ── Phase 3: Generate code stub ────────────────────────────────────────

    if (!config.dryRun) {
      runLog.write({
        ts: new Date().toISOString(), runId, phase: 'generate',
        issueNumber: issue.number, status: 'started',
      });

      try {
        const stub = generateCodeStub(issue, classification.label);
        const stubData = JSON.parse(stub) as { filename: string; content: string };

        const stubPath = path.resolve(stubData.filename);
        fs.mkdirSync(path.dirname(stubPath), { recursive: true });
        fs.writeFileSync(stubPath, stubData.content, 'utf-8');

        log.info('Code stub generated', { issueNumber: issue.number, stubPath });
        runLog.write({
          ts: new Date().toISOString(), runId, phase: 'generate',
          issueNumber: issue.number, status: 'completed',
          meta: { stubPath },
        });

        // ── Phase 4: Lint ──────────────────────────────────────────────────

        runLog.write({
          ts: new Date().toISOString(), runId, phase: 'lint',
          issueNumber: issue.number, status: 'started',
        });

        const lint = await runLint(process.cwd());
        if (!lint.passed) {
          log.warn('Lint failed — skipping commit for this issue', {
            issueNumber: issue.number,
            output: lint.output.substring(0, 500),
          });
          runLog.write({
            ts: new Date().toISOString(), runId, phase: 'lint',
            issueNumber: issue.number, status: 'error',
            error: lint.output.substring(0, 500),
          });
          continue;
        }

        runLog.write({
          ts: new Date().toISOString(), runId, phase: 'lint',
          issueNumber: issue.number, status: 'completed',
        });

        // ── Phase 5: Commit + push ─────────────────────────────────────────

        runLog.write({
          ts: new Date().toISOString(), runId, phase: 'commit',
          issueNumber: issue.number, status: 'started',
        });

        await git.add([stubData.filename]);
        await git.commit(
          `feat: stub implementation for #${issue.number} — ${issue.title.substring(0, 60)}\n\n` +
          `Auto-generated by Archon dev-loop (run: ${runId})\n` +
          `Task class: ${classification.label}\n` +
          `Issue: ${issue.html_url}`
        );
        await git.push();

        log.info('Committed and pushed', { issueNumber: issue.number });
        runLog.write({
          ts: new Date().toISOString(), runId, phase: 'commit',
          issueNumber: issue.number, status: 'completed',
        });
      } catch (err) {
        const report = buildErrorReport(runId, 'generate_commit', err, issue.number);
        log.error('Code generation/commit failed — aborting run', { report });
        runLog.write({
          ts: report.ts, runId, phase: 'generate_commit',
          issueNumber: issue.number, status: 'error', error: report.error,
        });
        // Abort entire run on unhandled error
        return;
      }
    } else {
      log.info('[DRY RUN] Would generate stub and commit for issue', {
        issueNumber: issue.number,
        taskClass: classification.label,
      });
    }
  }

  log.info('Dev loop run completed', { runId });
  runLog.write({ ts: new Date().toISOString(), runId, phase: 'run', status: 'completed' });
}

// ─── Main loop ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const config = getLoopConfig();
  const intervalMs = config.intervalHours * 60 * 60 * 1000;

  log.info('Archon dev-loop starting', {
    repo: config.githubRepo || '(not configured)',
    intervalHours: config.intervalHours,
    dryRun: config.dryRun,
  });

  // Run immediately, then on interval
  await runOnce(config);

  const handle = setInterval(() => {
    runOnce(config).catch((err: unknown) => {
      log.error('Unexpected top-level error in dev-loop — will retry on next interval', {
        error: String(err),
      });
    });
  }, intervalMs);

  process.on('SIGINT', () => {
    log.info('Dev-loop shutting down (SIGINT)');
    clearInterval(handle);
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    log.info('Dev-loop shutting down (SIGTERM)');
    clearInterval(handle);
    process.exit(0);
  });
}

main().catch((err: unknown) => {
  log.error('Fatal error in dev-loop', { error: String(err) });
  process.exit(1);
});
