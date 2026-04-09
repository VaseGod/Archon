/**
 * mcp/index.ts
 * Unified MCP server registry for Archon.
 *
 * This is the single connection point for all agent clients.
 * Starts all three MCP servers (Postgres, Confluence, Jira) in-process
 * using stdio transports and exposes them as a discoverable registry.
 *
 * Usage: npm run mcp:start
 */

import 'dotenv/config';
import { createLogger } from '../lib/logger.js';
import { createPostgresServer } from './servers/postgres.js';
import { createConfluenceServer } from './servers/confluence.js';
import { createJiraServer } from './servers/jira.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';

const log = createLogger('mcp:index');

// ─── Server registry ──────────────────────────────────────────────────────────

interface ServerRegistration {
  name: string;
  description: string;
  envRequired: string[];
  factory: () => Server;
}

export const SERVER_REGISTRY: ServerRegistration[] = [
  {
    name: 'postgres',
    description: 'PostgreSQL database — read-only query access',
    envRequired: ['POSTGRES_URL'],
    factory: createPostgresServer,
  },
  {
    name: 'confluence',
    description: 'Confluence wiki — space/page search and read',
    envRequired: ['CONFLUENCE_BASE_URL', 'CONFLUENCE_PAT'],
    factory: createConfluenceServer,
  },
  {
    name: 'jira',
    description: 'Jira issue tracker — search, create, comment',
    envRequired: ['JIRA_BASE_URL', 'JIRA_API_EMAIL', 'JIRA_API_KEY'],
    factory: createJiraServer,
  },
];

// ─── Health check ──────────────────────────────────────────────────────────────

function checkEnv(registration: ServerRegistration): { ok: boolean; missing: string[] } {
  const missing = registration.envRequired.filter((key) => !process.env[key]);
  return { ok: missing.length === 0, missing };
}

// ─── Start selected server ─────────────────────────────────────────────────────

async function startServer(registration: ServerRegistration): Promise<void> {
  const { ok, missing } = checkEnv(registration);
  if (!ok) {
    log.warn(`Skipping ${registration.name} server — missing env vars`, { missing });
    return;
  }

  try {
    const server = registration.factory();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    log.info(`${registration.name} MCP server started`, {
      name: registration.name,
      description: registration.description,
    });
  } catch (err) {
    log.error(`Failed to start ${registration.name} MCP server`, { error: String(err) });
    // Do not exit — other servers should still start
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  log.info('Archon MCP registry starting', { serverCount: SERVER_REGISTRY.length });

  // Log which servers are configured
  for (const reg of SERVER_REGISTRY) {
    const { ok, missing } = checkEnv(reg);
    log.info(`Server: ${reg.name}`, {
      configured: ok,
      ...(missing.length > 0 ? { missingEnv: missing } : {}),
    });
  }

  // Determine which server to run (when invoked individually, use SERVER_NAME env)
  const targetServer = process.env['MCP_SERVER'];
  if (targetServer) {
    const reg = SERVER_REGISTRY.find((r) => r.name === targetServer);
    if (!reg) {
      log.error(`Unknown MCP_SERVER: ${targetServer}`, {
        available: SERVER_REGISTRY.map((r) => r.name),
      });
      process.exit(1);
    }
    await startServer(reg);
    return;
  }

  // Default: start the first fully configured server (stdio transport = one server per process)
  const configured = SERVER_REGISTRY.filter((r) => checkEnv(r).ok);
  if (configured.length === 0) {
    log.warn('No MCP servers are fully configured. Set env vars from .env.example and retry.');
    log.info('Registry is available. Set MCP_SERVER=<name> to start a specific server.');
    return;
  }

  // Start the first configured server (stdio is single-server per process)
  const primary = configured[0];
  if (primary) {
    log.info(`Starting primary MCP server: ${primary.name}`, {
      hint: 'To start other servers, run: MCP_SERVER=<name> npm run mcp:start',
    });
    await startServer(primary);
  }
}

main().catch((err: unknown) => {
  log.error('Unhandled error in MCP registry', { error: String(err) });
  process.exit(1);
});
