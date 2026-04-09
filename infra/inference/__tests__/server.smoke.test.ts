/**
 * infra/inference/__tests__/server.smoke.test.ts
 * Smoke tests for inference configs — no process.exit or child_process spawning.
 */

import { getOllamaConfig } from '../ollama.config.js';
import { getLlamaCppConfig } from '../llama-cpp.config.js';

describe('infra/inference configs', () => {
  describe('OllamaConfig', () => {
    it('loads without throwing', () => {
      expect(() => getOllamaConfig()).not.toThrow();
    });

    it('has a valid host URL', () => {
      const cfg = getOllamaConfig();
      expect(cfg.host).toMatch(/^https?:\/\//);
    });

    it('has a non-empty model name', () => {
      const cfg = getOllamaConfig();
      expect(cfg.modelName.length).toBeGreaterThan(0);
    });

    it('flashAttention is boolean', () => {
      const cfg = getOllamaConfig();
      expect(typeof cfg.flashAttention).toBe('boolean');
    });

    it('memoryCeilingGB is a non-negative number', () => {
      const cfg = getOllamaConfig();
      expect(cfg.memoryCeilingGB).toBeGreaterThanOrEqual(0);
    });

    it('respects OLLAMA_HOST env override', () => {
      process.env['OLLAMA_HOST'] = 'http://custom-host:11434';
      const cfg = getOllamaConfig();
      expect(cfg.host).toBe('http://custom-host:11434');
      delete process.env['OLLAMA_HOST'];
    });

    it('respects OLLAMA_FLASH_ATTENTION=false override', () => {
      process.env['OLLAMA_FLASH_ATTENTION'] = 'false';
      const cfg = getOllamaConfig();
      expect(cfg.flashAttention).toBe(false);
      delete process.env['OLLAMA_FLASH_ATTENTION'];
    });
  });

  describe('LlamaCppConfig', () => {
    it('loads without throwing', () => {
      expect(() => getLlamaCppConfig()).not.toThrow();
    });

    it('ctxWindow is a positive integer', () => {
      const cfg = getLlamaCppConfig();
      expect(cfg.ctxWindow).toBeGreaterThan(0);
      expect(Number.isInteger(cfg.ctxWindow)).toBe(true);
    });

    it('nBatch is a positive integer', () => {
      const cfg = getLlamaCppConfig();
      expect(cfg.nBatch).toBeGreaterThan(0);
    });

    it('flashAttention is boolean', () => {
      const cfg = getLlamaCppConfig();
      expect(typeof cfg.flashAttention).toBe('boolean');
    });

    it('respects MODEL_PATH env override', () => {
      process.env['MODEL_PATH'] = '/tmp/test-model.gguf';
      const cfg = getLlamaCppConfig();
      expect(cfg.ggufPath).toContain('test-model.gguf');
      delete process.env['MODEL_PATH'];
    });

    it('respects LLAMA_CPP_CTX_WINDOW env override', () => {
      process.env['LLAMA_CPP_CTX_WINDOW'] = '8192';
      const cfg = getLlamaCppConfig();
      expect(cfg.ctxWindow).toBe(8192);
      delete process.env['LLAMA_CPP_CTX_WINDOW'];
    });
  });
});
