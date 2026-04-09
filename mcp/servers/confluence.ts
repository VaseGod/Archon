/**
 * mcp/servers/confluence.ts
 * MCP server: Confluence REST API → MCP adapter.
 *
 * Auth: Personal Access Token (PAT) via Authorization: Bearer header.
 *
 * Exposes:
 *   list_resources  — list all accessible Confluence spaces
 *   read_resource   — fetch a page by ID (confluence://pages/{id})
 *   call_tool       — search | get_children
 *
 * Dangerous actions (delete_page) are blocked unconditionally.
 */

import 'dotenv/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { createLogger } from '../../lib/logger.js';
import { textResult, errorResult } from '../shared/types.js';

const log = createLogger('mcp:confluence');

// ─── Config ───────────────────────────────────────────────────────────────────

interface ConfluenceConfig {
  baseUrl: string;
  pat: string;
}

function getConfig(): ConfluenceConfig {
  const baseUrl = process.env['CONFLUENCE_BASE_URL'];
  const pat = process.env['CONFLUENCE_PAT'];
  if (!baseUrl || !pat) {
    throw new Error('CONFLUENCE_BASE_URL and CONFLUENCE_PAT environment variables are required');
  }
  return { baseUrl: baseUrl.replace(/\/$/, ''), pat };
}

// ─── HTTP helper ──────────────────────────────────────────────────────────────

async function confluenceFetch<T>(path: string, config: ConfluenceConfig): Promise<T> {
  const url = `${config.baseUrl}/rest/api${path}`;
  log.debug('Confluence API request', { url });

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${config.pat}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`Confluence API error ${response.status}: ${await response.text()}`);
  }

  return response.json() as Promise<T>;
}

// ─── Response types ───────────────────────────────────────────────────────────

interface ConfluenceSpace {
  key: string;
  name: string;
  type: string;
  _links: { webui: string };
}

interface ConfluenceSpacesResponse {
  results: ConfluenceSpace[];
  size: number;
}

interface ConfluencePage {
  id: string;
  title: string;
  space: { key: string };
  body: { storage: { value: string } };
  version: { number: number };
  _links: { webui: string };
}

interface ConfluenceSearchResponse {
  results: Array<{
    id: string;
    title: string;
    excerpt: string;
    space: { key: string };
    _links: { webui: string };
  }>;
  totalSize: number;
}

interface ConfluenceChildrenResponse {
  page: {
    results: Array<{ id: string; title: string }>;
  };
}

// ─── Tool Schemas ──────────────────────────────────────────────────────────────

const SearchArgsSchema = z.object({
  query: z.string().min(1).describe('CQL search query (e.g. "text ~ \\"deployment\\"")'),
  limit: z.number().int().min(1).max(50).optional().default(10),
  spaceKey: z.string().optional().describe('Limit search to a specific space'),
});

const GetChildrenArgsSchema = z.object({
  pageId: z.string().min(1).describe('Parent page ID'),
  limit: z.number().int().min(1).max(50).optional().default(25),
});

// ─── Server Factory ────────────────────────────────────────────────────────────

export function createConfluenceServer(): Server {
  const server = new Server(
    { name: 'archon-confluence', version: '1.0.0' },
    { capabilities: { resources: {}, tools: {} } }
  );

  // ── list_resources: enumerate spaces ─────────────────────────────────────

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const config = getConfig();
    const data = await confluenceFetch<ConfluenceSpacesResponse>(
      '/space?limit=50&type=global',
      config
    );

    const resources = data.results.map((space) => ({
      uri: `confluence://spaces/${space.key}`,
      name: space.name,
      description: `Confluence space: ${space.key} (${space.type})`,
      mimeType: 'application/json',
    }));

    log.info('list_resources', { spaceCount: resources.length });
    return { resources };
  });

  // ── read_resource: fetch page content ────────────────────────────────────

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const uri = req.params.uri;
    const pageMatch = /^confluence:\/\/pages\/(\d+)$/.exec(uri);
    const spaceMatch = /^confluence:\/\/spaces\/([A-Z0-9]+)$/.exec(uri);

    if (pageMatch) {
      const pageId = pageMatch[1] ?? '';
      const config = getConfig();
      try {
        const page = await confluenceFetch<ConfluencePage>(
          `/content/${pageId}?expand=body.storage,version,space`,
          config
        );
        const text = JSON.stringify(
          {
            id: page.id,
            title: page.title,
            space: page.space.key,
            version: page.version.number,
            url: `${config.baseUrl}${page._links.webui}`,
            body: page.body.storage.value,
          },
          null,
          2
        );
        log.info('read_resource/page', { pageId, title: page.title });
        return { contents: [{ uri, mimeType: 'application/json', text }] };
      } catch (err) {
        return { contents: [{ uri, mimeType: 'text/plain', text: String(err) }] };
      }
    }

    if (spaceMatch) {
      const spaceKey = spaceMatch[1] ?? '';
      const config = getConfig();
      try {
        const data = await confluenceFetch<ConfluenceSpacesResponse>(
          `/space/${spaceKey}?expand=homepage`,
          config
        );
        return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] };
      } catch (err) {
        return { contents: [{ uri, mimeType: 'text/plain', text: String(err) }] };
      }
    }

    return { contents: [errorResult(`Unsupported Confluence URI format: ${uri}`)] };
  });

  // ── list_tools ────────────────────────────────────────────────────────────

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: 'search',
        description: 'Search Confluence using CQL (Confluence Query Language)',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'CQL query string' },
            limit: { type: 'number', description: 'Max results (1-50, default 10)' },
            spaceKey: { type: 'string', description: 'Restrict to a specific space key' },
          },
          required: ['query'],
        },
      },
      {
        name: 'get_children',
        description: 'List child pages of a given parent page',
        inputSchema: {
          type: 'object',
          properties: {
            pageId: { type: 'string', description: 'Parent page ID' },
            limit: { type: 'number', description: 'Max results (1-50, default 25)' },
          },
          required: ['pageId'],
        },
      },
    ],
  }));

  // ── call_tool ─────────────────────────────────────────────────────────────

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const { name, arguments: rawArgs } = req.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const config = getConfig();

    try {
      if (name === 'search') {
        const parsed = SearchArgsSchema.parse(args);
        let cql = `text ~ "${parsed.query}" AND type = page`;
        if (parsed.spaceKey) cql += ` AND space.key = "${parsed.spaceKey}"`;

        const data = await confluenceFetch<ConfluenceSearchResponse>(
          `/content/search?cql=${encodeURIComponent(cql)}&limit=${parsed.limit}&expand=space`,
          config
        );

        const results = data.results.map((r) => ({
          id: r.id,
          title: r.title,
          space: r.space.key,
          excerpt: r.excerpt,
          url: `${config.baseUrl}${r._links.webui}`,
        }));

        log.info('call_tool/search', { query: parsed.query, resultCount: results.length });
        return textResult(JSON.stringify({ totalSize: data.totalSize, results }, null, 2));

      } else if (name === 'get_children') {
        const parsed = GetChildrenArgsSchema.parse(args);
        const data = await confluenceFetch<ConfluenceChildrenResponse>(
          `/content/${parsed.pageId}/child?expand=page&limit=${parsed.limit}`,
          config
        );

        log.info('call_tool/get_children', { pageId: parsed.pageId });
        return textResult(JSON.stringify(data.page.results, null, 2));

      } else if (name === 'delete_page') {
        log.warn('call_tool/delete_page BLOCKED — unconditionally denied', {});
        return errorResult('delete_page is unconditionally blocked. See mcp/SKILL.md guardrails.');
      }

      return errorResult(`Unknown tool: ${name}`);
    } catch (err) {
      log.error('call_tool error', { tool: name, error: String(err) });
      return errorResult(String(err));
    }
  });

  return server;
}

// ─── Standalone entry point ───────────────────────────────────────────────────

if (process.argv[1]?.endsWith('confluence.ts') || process.argv[1]?.endsWith('confluence.js')) {
  const server = createConfluenceServer();
  const transport = new StdioServerTransport();
  server.connect(transport).then(() => {
    log.info('Confluence MCP server started (stdio transport)');
  }).catch((err: unknown) => {
    log.error('Failed to start Confluence MCP server', { error: String(err) });
    process.exit(1);
  });
}
