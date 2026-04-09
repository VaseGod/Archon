/**
 * lib/hardware.ts
 * Hardware detection utility for Archon.
 *
 * Detects:
 *  - Apple Silicon (arch: arm64 + darwin) with unified memory via sysctl
 *  - NVIDIA GPUs via nvidia-smi (Linux/Windows)
 *
 * Exports:
 *  - HardwareProfile — structured hardware info
 *  - getHardwareProfile() — async probe
 *  - getOptimalBackend() — 'ollama' | 'llama-cpp'
 */

import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { createLogger } from './logger.js';

const execFileAsync = promisify(execFile);
const log = createLogger('hardware');

// ─── Types ────────────────────────────────────────────────────────────────────

export type InferenceBackend = 'ollama' | 'llama-cpp';

export interface AppleSiliconInfo {
  kind: 'apple-silicon';
  /** Total unified memory in bytes */
  totalMemoryBytes: number;
  /** Total unified memory in GB */
  totalMemoryGB: number;
  /** e.g. "M3 Ultra" — best-effort from sysctl hw.model */
  chipModel: string;
}

export interface NvidiaGpuInfo {
  kind: 'nvidia';
  /** VRAM across all detected GPUs in MB */
  totalVramMB: number;
  /** VRAM in GB */
  totalVramGB: number;
  /** Names of all detected GPUs */
  gpuNames: string[];
  gpuCount: number;
}

export interface CpuOnlyInfo {
  kind: 'cpu-only';
  totalMemoryBytes: number;
  totalMemoryGB: number;
}

export type HardwareProfile = AppleSiliconInfo | NvidiaGpuInfo | CpuOnlyInfo;

// ─── Apple Silicon Detection ──────────────────────────────────────────────────

async function probeAppleSilicon(): Promise<AppleSiliconInfo | null> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return null;

  try {
    // hw.memsize returns total RAM in bytes (unified memory on Apple Silicon)
    const { stdout: memOut } = await execFileAsync('sysctl', ['-n', 'hw.memsize']);
    const totalMemoryBytes = parseInt(memOut.trim(), 10);

    // hw.model gives the Mac model identifier, e.g. "Mac14,13" or "MacPro7,1"
    const { stdout: modelOut } = await execFileAsync('sysctl', ['-n', 'hw.model']);
    const rawModel = modelOut.trim();

    // Best-effort chip label from machdep.cpu.brand_string
    let chipModel = 'Apple Silicon';
    try {
      const { stdout: brandOut } = await execFileAsync('sysctl', ['-n', 'machdep.cpu.brand_string']);
      chipModel = brandOut.trim() || rawModel;
    } catch {
      chipModel = rawModel;
    }

    const totalMemoryGB = totalMemoryBytes / (1024 ** 3);
    log.info('Detected Apple Silicon', { chipModel, totalMemoryGB: Math.round(totalMemoryGB) });

    return {
      kind: 'apple-silicon',
      totalMemoryBytes,
      totalMemoryGB,
      chipModel,
    };
  } catch (err) {
    log.warn('Could not probe Apple Silicon info via sysctl', { err: String(err) });
    return null;
  }
}

// ─── NVIDIA Detection ─────────────────────────────────────────────────────────

async function probeNvidia(): Promise<NvidiaGpuInfo | null> {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [
      '--query-gpu=name,memory.total',
      '--format=csv,noheader,nounits',
    ]);

    const lines = stdout.trim().split('\n').filter((l) => l.trim().length > 0);
    if (lines.length === 0) return null;

    let totalVramMB = 0;
    const gpuNames: string[] = [];

    for (const line of lines) {
      const parts = line.split(',').map((p) => p.trim());
      if (parts.length < 2) continue;
      const name = parts[0] ?? 'Unknown GPU';
      const vramMB = parseInt(parts[1] ?? '0', 10);
      gpuNames.push(name);
      totalVramMB += vramMB;
    }

    const totalVramGB = totalVramMB / 1024;
    log.info('Detected NVIDIA GPU(s)', { gpuNames, totalVramGB: Math.round(totalVramGB) });

    return {
      kind: 'nvidia',
      totalVramMB,
      totalVramGB,
      gpuNames,
      gpuCount: gpuNames.length,
    };
  } catch {
    return null;  // nvidia-smi not found or no NVIDIA GPU
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Probe the host hardware and return a structured profile.
 * Detection priority: Apple Silicon → NVIDIA → CPU-only
 */
export async function getHardwareProfile(): Promise<HardwareProfile> {
  const apple = await probeAppleSilicon();
  if (apple !== null) return apple;

  const nvidia = await probeNvidia();
  if (nvidia !== null) return nvidia;

  const totalMemoryBytes = os.totalmem();
  log.info('No GPU detected, falling back to CPU-only mode', {
    totalMemoryGB: Math.round(totalMemoryBytes / (1024 ** 3)),
  });

  return {
    kind: 'cpu-only',
    totalMemoryBytes,
    totalMemoryGB: totalMemoryBytes / (1024 ** 3),
  };
}

/**
 * Returns the optimal inference backend for the detected hardware.
 *
 * Decision logic:
 *  - Apple Silicon ≥32GB → ollama (best native Metal support)
 *  - Apple Silicon <32GB → llama-cpp (finer memory control)
 *  - NVIDIA ≥12GB VRAM   → ollama (CUDA support)
 *  - NVIDIA <12GB        → llama-cpp (GGUF quantized)
 *  - CPU-only            → llama-cpp (GGUF is most portable)
 */
export async function getOptimalBackend(): Promise<InferenceBackend> {
  const forced = process.env['INFERENCE_BACKEND'];
  if (forced === 'ollama' || forced === 'llama-cpp') {
    log.info('Backend forced by INFERENCE_BACKEND env var', { backend: forced });
    return forced;
  }

  const profile = await getHardwareProfile();

  switch (profile.kind) {
    case 'apple-silicon':
      return profile.totalMemoryGB >= 32 ? 'ollama' : 'llama-cpp';

    case 'nvidia':
      return profile.totalVramGB >= 12 ? 'ollama' : 'llama-cpp';

    case 'cpu-only':
      return 'llama-cpp';
  }
}
