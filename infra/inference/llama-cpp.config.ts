/**
 * infra/inference/llama-cpp.config.ts
 * Configuration for the llama.cpp inference backend.
 */

import 'dotenv/config';
import path from 'node:path';

export interface LlamaCppConfig {
  /** Absolute path to the GGUF model file */
  ggufPath: string;
  /** CPU thread count (0 = auto-detect from os.cpus()) */
  nThreads: number;
  /** Context window size in tokens */
  ctxWindow: number;
  /** Enable flash attention (--flash-attn flag) */
  flashAttention: boolean;
  /** Host to bind the llama-server HTTP API */
  host: string;
  /** Port for the llama-server HTTP API */
  port: number;
  /** Number of GPU layers to offload to Metal/CUDA (-1 = all) */
  nGpuLayers: number;
  /** Batch size for prompt processing */
  nBatch: number;
  /** llama-server binary path or name (resolved from PATH) */
  serverBin: string;
}

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = parseInt(raw, 10);
  return isNaN(parsed) ? fallback : parsed;
}

export function getLlamaCppConfig(): LlamaCppConfig {
  const rawPath = process.env['MODEL_PATH'] ?? '';
  const ggufPath = rawPath !== '' ? path.resolve(rawPath) : '';

  return {
    ggufPath,
    nThreads: parseIntEnv('LLAMA_CPP_THREADS', 0),
    ctxWindow: parseIntEnv('LLAMA_CPP_CTX_WINDOW', 4096),
    flashAttention: process.env['LLAMA_CPP_FLASH_ATTENTION'] !== 'false',
    host: process.env['LLAMA_CPP_HOST_BIND'] ?? '127.0.0.1',
    port: parseIntEnv('LLAMA_CPP_PORT', 8080),
    nGpuLayers: parseIntEnv('LLAMA_CPP_N_GPU_LAYERS', -1),
    nBatch: parseIntEnv('LLAMA_CPP_N_BATCH', 512),
    serverBin: process.env['LLAMA_SERVER_BIN'] ?? 'llama-server',
  };
}

export const llamaCppConfig: LlamaCppConfig = getLlamaCppConfig();
