/**
 * infra/inference/server.ts
 * Entry point for `npm run inference:start`.
 *
 * 1. Detects hardware and selects optimal backend.
 * 2. Validates model presence / config.
 * 3. Spawns Ollama or llama-server as a managed child process.
 * 4. Forwards stdout/stderr as structured JSON logs.
 * 5. Handles graceful shutdown on SIGINT/SIGTERM.
 */

import 'dotenv/config';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { createLogger } from '../../lib/logger.js';
import { getHardwareProfile, getOptimalBackend } from '../../lib/hardware.js';
import { getOllamaConfig } from './ollama.config.js';
import { getLlamaCppConfig } from './llama-cpp.config.js';

const log = createLogger('inference:server');

// ─── Validation ───────────────────────────────────────────────────────────────

function validateOllama(): void {
  const cfg = getOllamaConfig();
  log.info('Ollama config loaded', {
    host: cfg.host,
    model: cfg.modelName,
    flashAttention: cfg.flashAttention,
    memoryCeilingGB: cfg.memoryCeilingGB,
  });
}

function validateLlamaCpp(): void {
  const cfg = getLlamaCppConfig();

  if (cfg.ggufPath === '') {
    log.error('MODEL_PATH env var is required for llama-cpp backend', {
      hint: 'Set MODEL_PATH=/absolute/path/to/model.gguf in your .env file',
    });
    process.exit(1);
  }

  if (!fs.existsSync(cfg.ggufPath)) {
    log.error('GGUF model file not found', {
      ggufPath: cfg.ggufPath,
      hint: 'Run: bash scripts/download-model.sh',
    });
    process.exit(1);
  }

  log.info('llama-cpp config loaded', {
    ggufPath: cfg.ggufPath,
    nThreads: cfg.nThreads === 0 ? os.cpus().length : cfg.nThreads,
    ctxWindow: cfg.ctxWindow,
    flashAttention: cfg.flashAttention,
    nGpuLayers: cfg.nGpuLayers,
  });
}

// ─── Process Spawners ─────────────────────────────────────────────────────────

function spawnOllama(): ReturnType<typeof spawn> {
  const cfg = getOllamaConfig();

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OLLAMA_HOST: cfg.host,
    OLLAMA_MAX_LOADED_MODELS: '1',
  };

  if (cfg.flashAttention) {
    env['OLLAMA_FLASH_ATTENTION'] = '1';
  }
  if (cfg.memoryCeilingGB > 0) {
    // Ollama uses OLLAMA_MAX_VRAM (bytes) or OLLAMA_MEM_GB depending on version
    env['OLLAMA_MAX_VRAM'] = String(Math.floor(cfg.memoryCeilingGB * 1024 * 1024 * 1024));
  }

  log.info('Spawning Ollama server', { host: cfg.host, model: cfg.modelName });

  const proc = spawn('ollama', ['serve'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Load the model after server is ready
  let serverReady = false;
  proc.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    log.debug('ollama stdout', { text: text.trim() });
    if (!serverReady && text.includes('Listening on')) {
      serverReady = true;
      log.info('Ollama server ready — pulling model', { model: cfg.modelName });
      spawn('ollama', ['pull', cfg.modelName], { stdio: 'inherit' });
    }
  });
  proc.stderr?.on('data', (chunk: Buffer) => {
    log.debug('ollama stderr', { text: chunk.toString().trim() });
  });

  return proc;
}

function spawnLlamaCpp(): ReturnType<typeof spawn> {
  const cfg = getLlamaCppConfig();
  const threads = cfg.nThreads === 0 ? os.cpus().length : cfg.nThreads;

  const args = [
    '--model', cfg.ggufPath,
    '--threads', String(threads),
    '--ctx-size', String(cfg.ctxWindow),
    '--batch-size', String(cfg.nBatch),
    '--n-gpu-layers', String(cfg.nGpuLayers),
    '--host', cfg.host,
    '--port', String(cfg.port),
  ];

  if (cfg.flashAttention) {
    args.push('--flash-attn');
  }

  log.info('Spawning llama-server', {
    bin: cfg.serverBin,
    model: cfg.ggufPath,
    threads,
    ctxWindow: cfg.ctxWindow,
    flashAttention: cfg.flashAttention,
    port: cfg.port,
  });

  const proc = spawn(cfg.serverBin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  proc.stdout?.on('data', (chunk: Buffer) => {
    log.info('llama-server', { text: chunk.toString().trim() });
  });
  proc.stderr?.on('data', (chunk: Buffer) => {
    log.warn('llama-server stderr', { text: chunk.toString().trim() });
  });

  return proc;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  log.info('Archon inference server starting');

  const profile = await getHardwareProfile();
  log.info('Hardware profile detected', {
    kind: profile.kind,
    ...(profile.kind === 'apple-silicon'
      ? { chipModel: profile.chipModel, totalMemoryGB: Math.round(profile.totalMemoryGB) }
      : profile.kind === 'nvidia'
        ? { gpuNames: profile.gpuNames, totalVramGB: Math.round(profile.totalVramGB) }
        : { totalMemoryGB: Math.round(profile.totalMemoryGB) }),
  });

  const backend = await getOptimalBackend();
  log.info('Selected inference backend', { backend });

  // Validate config before spawning
  if (backend === 'ollama') {
    validateOllama();
  } else {
    validateLlamaCpp();
  }

  const proc = backend === 'ollama' ? spawnOllama() : spawnLlamaCpp();

  proc.on('error', (err) => {
    log.error('Failed to spawn inference backend', {
      backend,
      error: err.message,
      hint: backend === 'ollama'
        ? 'Is Ollama installed? Run: brew install ollama'
        : 'Is llama-server in PATH? Build llama.cpp or install via Homebrew: brew install llama.cpp',
    });
    process.exit(1);
  });

  proc.on('exit', (code, signal) => {
    if (code !== 0 && signal === null) {
      log.error('Inference backend exited unexpectedly', { backend, code, signal });
      process.exit(code ?? 1);
    } else {
      log.info('Inference backend exited', { backend, code, signal });
    }
  });

  // ─── Graceful shutdown ──────────────────────────────────────────────────────
  const shutdown = (signal: string): void => {
    log.info('Received shutdown signal', { signal });
    proc.kill('SIGTERM');
    setTimeout(() => {
      log.warn('Process did not exit cleanly, sending SIGKILL');
      proc.kill('SIGKILL');
      process.exit(0);
    }, 5000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  log.info('Inference server running. Press Ctrl+C to stop.', { backend });
}

main().catch((err: unknown) => {
  log.error('Unhandled error in inference server', { error: String(err) });
  process.exit(1);
});
