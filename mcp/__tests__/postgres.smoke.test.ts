/**
 * mcp/__tests__/postgres.smoke.test.ts
 * Smoke tests for the Postgres MCP server.
 * Tests server instantiation and handler registration — no live DB needed.
 */

import { createPostgresServer } from '../servers/postgres.js';
import { createConfluenceServer } from '../servers/confluence.js';
import { createJiraServer } from '../servers/jira.js';
import { SERVER_REGISTRY } from '../index.js';

describe('MCP Server Registry', () => {
  it('registry has exactly 3 servers', () => {
    expect(SERVER_REGISTRY).toHaveLength(3);
  });

  it('registry server names are unique', () => {
    const names = SERVER_REGISTRY.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every registry entry has required envRequired fields', () => {
    for (const reg of SERVER_REGISTRY) {
      expect(reg.name).toBeTruthy();
      expect(reg.description).toBeTruthy();
      expect(Array.isArray(reg.envRequired)).toBe(true);
      expect(reg.envRequired.length).toBeGreaterThan(0);
      expect(typeof reg.factory).toBe('function');
    }
  });

  it('registry contains postgres, confluence, jira', () => {
    const names = SERVER_REGISTRY.map((r) => r.name);
    expect(names).toContain('postgres');
    expect(names).toContain('confluence');
    expect(names).toContain('jira');
  });
});

describe('Postgres MCP Server', () => {
  it('instantiates without throwing', () => {
    expect(() => createPostgresServer()).not.toThrow();
  });

  it('returns a Server object with connect method', () => {
    const server = createPostgresServer();
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe('function');
  });
});

describe('Confluence MCP Server', () => {
  it('instantiates without throwing', () => {
    expect(() => createConfluenceServer()).not.toThrow();
  });

  it('returns a Server object with connect method', () => {
    const server = createConfluenceServer();
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe('function');
  });
});

describe('Jira MCP Server', () => {
  it('instantiates without throwing', () => {
    expect(() => createJiraServer()).not.toThrow();
  });

  it('returns a Server object with connect method', () => {
    const server = createJiraServer();
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe('function');
  });
});

describe('DangerousActionBlockedError', () => {
  it('blocks create_issue without confirm flag', async () => {
    const { requireConfirmation, DangerousActionBlockedError } = await import('../shared/types.js');
    expect(() => requireConfirmation({}, 'create_issue')).toThrow(DangerousActionBlockedError);
    expect(() => requireConfirmation({ confirm: false }, 'create_issue')).toThrow(DangerousActionBlockedError);
  });

  it('passes with confirm: true', async () => {
    const { requireConfirmation } = await import('../shared/types.js');
    expect(() => requireConfirmation({ confirm: true, reason: 'test' }, 'create_issue')).not.toThrow();
  });
});
