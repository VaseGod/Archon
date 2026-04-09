/**
 * lib/__tests__/hardware.test.ts
 * Smoke tests for the hardware detection utility.
 */

import { getHardwareProfile, getOptimalBackend } from '../hardware.js';
import type { HardwareProfile, InferenceBackend } from '../hardware.js';

describe('hardware', () => {
  describe('getHardwareProfile()', () => {
    it('should return a valid HardwareProfile without throwing', async () => {
      const profile: HardwareProfile = await getHardwareProfile();
      expect(profile).toBeDefined();
      expect(['apple-silicon', 'nvidia', 'cpu-only']).toContain(profile.kind);
    });

    it('should return a profile with positive memory values', async () => {
      const profile: HardwareProfile = await getHardwareProfile();
      if (profile.kind === 'apple-silicon' || profile.kind === 'cpu-only') {
        expect(profile.totalMemoryBytes).toBeGreaterThan(0);
        expect(profile.totalMemoryGB).toBeGreaterThan(0);
      }
      if (profile.kind === 'nvidia') {
        expect(profile.totalVramMB).toBeGreaterThan(0);
        expect(profile.gpuCount).toBeGreaterThan(0);
        expect(profile.gpuNames.length).toBe(profile.gpuCount);
      }
    });
  });

  describe('getOptimalBackend()', () => {
    const VALID_BACKENDS: InferenceBackend[] = ['ollama', 'llama-cpp'];

    it('should return a valid backend string', async () => {
      const backend: InferenceBackend = await getOptimalBackend();
      expect(VALID_BACKENDS).toContain(backend);
    });

    it('should respect INFERENCE_BACKEND env override for ollama', async () => {
      process.env['INFERENCE_BACKEND'] = 'ollama';
      const backend = await getOptimalBackend();
      expect(backend).toBe('ollama');
      delete process.env['INFERENCE_BACKEND'];
    });

    it('should respect INFERENCE_BACKEND env override for llama-cpp', async () => {
      process.env['INFERENCE_BACKEND'] = 'llama-cpp';
      const backend = await getOptimalBackend();
      expect(backend).toBe('llama-cpp');
      delete process.env['INFERENCE_BACKEND'];
    });
  });
});
