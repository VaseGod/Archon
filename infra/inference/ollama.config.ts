/**
 * infra/inference/ollama.config.ts
 * Configuration for the Ollama inference backend.
 */

import 'dotenv/config';

export interface OllamaConfig {
  /** Ollama server endpoint */
  host: string;
  /** Model to load — full name as registered in Ollama registry */
  modelName: string;
  /** Enable flash attention (requires Ollama ≥0.3 + compatible hardware) */
  flashAttention: boolean;
  /** Maximum memory Ollama may use (GB). 0 = unlimited */
  memoryCeilingGB: number;
  /** Request timeout in milliseconds */
  timeoutMs: number;
  /** Number of GPU layers to offload (-1 = all) */
  numGpuLayers: number;
}

function parseIntEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = parseInt(raw, 10);
  return isNaN(parsed) ? fallback : parsed;
}

function parseFloatEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return fallback;
  const parsed = parseFloat(raw);
  return isNaN(parsed) ? fallback : parsed;
}

export function getOllamaConfig(): OllamaConfig {
  return {
    host: process.env['OLLAMA_HOST'] ?? 'http://localhost:11434',
    // Default to GLM-5.1 Q4_K_M; override via OLLAMA_MODEL env
    modelName: process.env['OLLAMA_MODEL'] ?? 'glm-5.1:q4_k_m',
    flashAttention: process.env['OLLAMA_FLASH_ATTENTION'] !== 'false',
    memoryCeilingGB: parseFloatEnv('OLLAMA_MEMORY_CEILING_GB', 80),
    timeoutMs: parseIntEnv('OLLAMA_TIMEOUT_MS', 120_000),
    numGpuLayers: parseIntEnv('OLLAMA_NUM_GPU_LAYERS', -1),
  };
}

export const ollamaConfig: OllamaConfig = getOllamaConfig();
