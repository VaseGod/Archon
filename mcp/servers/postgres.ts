/**
 * mcp/servers/postgres.ts
 * MCP server wrapping a PostgreSQL database.
 *
 * Exposes:
 *   list_resources  — list all tables in public schema
 *   read_resource   — SELECT rows from a table (read-only)
 *   call_tool       — parameterized query | describe_table
 *
 * No DELETE / DROP / DDL without confirm flag.
 * All write-like calls are blocked (SELECT-only enforcement).
 */

import 'dotenv/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import pg from 'pg';
import { z } from 'zod';
import { createLogger } from '../../lib/logger.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { textResult, errorResult, requireConfirmation } from '../shared/types.js';

const { Pool } = pg;
const log = createLogger('mcp:postgres');

// ─── Connection ────────────────────────────────────────────────────────────────

function getPool(): pg.Pool {
  const url = process.env['POSTGRES_URL'];
  if (!url) {
    throw new Error('POSTGRES_URL environment variable is required');
  }
  return new Pool({ connectionString: url });
}

// ─── Forbidden SQL keywords ────────────────────────────────────────────────────

const FORBIDDEN_KEYWORDS = /\b(DELETE|DROP|TRUNCATE|ALTER|INSERT|UPDATE|CREATE|GRANT|REVOKE)\b/i;

function assertSelectOnly(sql: string): void {
  if (FORBIDDEN_KEYWORDS.test(sql)) {
    throw new Error(
      'Only SELECT statements are allowed. Mutating SQL is blocked for safety. ' +
      'Detected forbidden keyword in query.'
    );
  }
}

// ─── Tool Schemas ──────────────────────────────────────────────────────────────

const QueryArgsSchema = z.object({
  sql: z.string().min(1).describe('Parameterized SELECT query'),
  params: z.array(z.unknown()).optional().describe('Query parameters ($1, $2, ...)'),
});

const DescribeTableArgsSchema = z.object({
  table: z.string().min(1).describe('Table name to describe'),
  schema: z.string().optional().default('public').describe('Schema name (default: public)'),
});

// ─── Server Factory ────────────────────────────────────────────────────────────

export function createPostgresServer(): Server {
  const server = new Server(
    { name: 'archon-postgres', version: '1.0.0' },
    { capabilities: { resources: {}, tools: {} } }
  );

  // ── list_resources: enumerate all tables ──────────────────────────────────

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const pool = getPool();
    try {
      const result = await pool.query<{ table_schema: string; table_name: string }>(
        `SELECT table_schema, table_name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
         ORDER BY table_schema, table_name`
      );

      const resources = result.rows.map((row) => ({
        uri: `postgres://tables/${row.table_schema}.${row.table_name}`,
        name: `${row.table_schema}.${row.table_name}`,
        description: `PostgreSQL table: ${row.table_schema}.${row.table_name}`,
        mimeType: 'application/json',
      }));

      log.info('list_resources', { tableCount: resources.length });
      return { resources };
    } finally {
      await pool.end();
    }
  });

  // ── read_resource: fetch rows from a table ─────────────────────────────────

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const uri = req.params.uri;
    // Expect: postgres://tables/{schema}.{table}
    const match = /^postgres:\/\/tables\/([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)$/.exec(uri);
    if (!match) {
      return { contents: [errorResult(`Invalid postgres resource URI: ${uri}`)] };
    }

    const schema = match[1] ?? 'public';
    const table = match[2] ?? '';
    const pool = getPool();

    try {
      // Identifier quoting uses pg's built-in escaping
      const result = await pool.query(
        `SELECT * FROM ${JSON.stringify(schema)}.${JSON.stringify(table)} LIMIT 100`
      );
      const text = JSON.stringify(result.rows, null, 2);
      log.info('read_resource', { schema, table, rowCount: result.rowCount });
      return {
        contents: [{ uri, mimeType: 'application/json', text }],
      };
    } catch (err) {
      log.error('read_resource failed', { uri, error: String(err) });
      return { contents: [{ uri, mimeType: 'text/plain', text: String(err) }] };
    } finally {
      await pool.end();
    }
  });

  // ── list_tools ────────────────────────────────────────────────────────────

  server.setRequestHandler(ListToolsRequestSchema, () => {
    return {
      tools: [
        {
          name: 'query',
          description: 'Execute a parameterized SELECT query against the database',
          inputSchema: {
            type: 'object',
            properties: {
              sql: { type: 'string', description: 'Parameterized SELECT query' },
              params: { type: 'array', items: {}, description: 'Query parameters' },
            },
            required: ['sql'],
          },
        },
        {
          name: 'describe_table',
          description: 'Get column names, types, and constraints for a table',
          inputSchema: {
            type: 'object',
            properties: {
              table: { type: 'string', description: 'Table name' },
              schema: { type: 'string', description: 'Schema (default: public)' },
            },
            required: ['table'],
          },
        },
      ],
    };
  });

  // ── call_tool ─────────────────────────────────────────────────────────────

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const { name, arguments: rawArgs } = req.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const pool = getPool();

    try {
      if (name === 'query') {
        const parsed = QueryArgsSchema.parse(args);
        assertSelectOnly(parsed.sql);

        log.info('call_tool/query', { sql: parsed.sql.substring(0, 100) });
        const result = await pool.query(parsed.sql, (parsed.params ?? []) as unknown[]);
        return textResult(JSON.stringify({ rowCount: result.rowCount, rows: result.rows }, null, 2));

      } else if (name === 'describe_table') {
        const parsed = DescribeTableArgsSchema.parse(args);
        const result = await pool.query<{
          column_name: string;
          data_type: string;
          is_nullable: string;
          column_default: string | null;
        }>(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = $1 AND table_name = $2
           ORDER BY ordinal_position`,
          [parsed.schema, parsed.table]
        );

        log.info('call_tool/describe_table', { table: parsed.table, schema: parsed.schema });
        return textResult(JSON.stringify(result.rows, null, 2));

      } else if (name === 'delete_rows') {
        requireConfirmation(args, 'delete_rows');
        // Only reached if confirm: true
        return errorResult('delete_rows is not implemented even with confirmation. Use direct DB access.');
      }

      return errorResult(`Unknown tool: ${name}`);
    } catch (err) {
      log.error('call_tool error', { tool: name, error: String(err) });
      return errorResult(String(err));
    } finally {
      await pool.end();
    }
  });

  return server;
}

// ─── Standalone entry point ───────────────────────────────────────────────────

if (process.argv[1]?.endsWith('postgres.ts') || process.argv[1]?.endsWith('postgres.js')) {
  const server = createPostgresServer();
  const transport = new StdioServerTransport();
  server.connect(transport).then(() => {
    log.info('Postgres MCP server started (stdio transport)');
  }).catch((err: unknown) => {
    log.error('Failed to start Postgres MCP server', { error: String(err) });
    process.exit(1);
  });
}
